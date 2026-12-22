import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isGeminiConfigured, getGeminiModelName } from "@/lib/ai/gemini";
import { validateSourceDocument } from "@/lib/ai/sourceDocument";
import { ensureTenantPlan, getAiQuotaStatus, recordAiUsage } from "@/lib/tenantPlan";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentImportEnabled } from "@/lib/documents/featureFlag";
import { generateRestrictedHtmlPrototype } from "@/lib/documents/htmlFormPrototype";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!isDocumentImportEnabled()) return NextResponse.json({ error: "Document import is not enabled." }, { status: 404 });
  if (!isGeminiConfigured()) return NextResponse.json({ error: "Gemini is not configured." }, { status: 503 });
  let stage = "reading request";
  try {
    const form = await req.formData();
    const tenantSlug = String(form.get("tenantSlug") || "").trim();
    const userInstructions = String(form.get("prompt") || "").trim();
    const file = form.get("file");
    if (!tenantSlug || !(file instanceof File)) return NextResponse.json({ error: "Choose a document before continuing." }, { status: 400 });
    if (userInstructions.length > 2000) return NextResponse.json({ error: "Keep your instructions under 2,000 characters." }, { status: 400 });

    const source = validateSourceDocument(file);
    if (!source.ok) return NextResponse.json({ error: source.error }, { status: 400 });
    const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const validSource = source.mimeType === "application/pdf"
      ? new TextDecoder().decode(header.slice(0, 5)) === "%PDF-"
      : source.mimeType === "image/jpeg"
        ? header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
        : header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47 && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
    if (!validSource) return NextResponse.json({ error: "The uploaded file does not match its PDF or image type." }, { status: 400 });

    stage = "checking workspace access";
    const auth = await authorizeDocumentRequest(req, tenantSlug, "forms.create");
    if ("response" in auth) return auth.response;
    stage = "checking workspace plan";
    const plan = await ensureTenantPlan(auth.supabase, auth.tenant.id as string);
    const quota = await getAiQuotaStatus(auth.supabase, auth.tenant.id as string, plan);
    if (!quota.allowed) return NextResponse.json({ error: `AI form limit reached (${quota.used}/${quota.limit}).`, code: "AI_QUOTA_EXCEEDED", quota }, { status: 402 });

    stage = "creating the document draft";
    const document = await generateRestrictedHtmlPrototype(file, userInstructions);
    await recordAiUsage(auth.supabase, {
      tenantId: auth.tenant.id as string,
      userId: auth.user.id,
      usageKind: "form_ai_generate",
      metadata: { phase: "document-html-draft", model: getGeminiModelName(), mimeType: source.mimeType },
    });
    return NextResponse.json({ document, model: getGeminiModelName() });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : "Unknown error";
    const temporarilyUnavailable = /high demand|overloaded|service unavailable|temporarily unavailable|resource exhausted|too many requests|rate limit/i.test(detail);
    const timedOut = /timed out|timeout|deadline exceeded|aborterror/i.test(detail);
    const outputLimit = /max_tokens|output.token limit|response was truncated|too large for one pass/i.test(detail);
    const unreadableSource = /could not read|unable to read|no readable text|text extraction failed|ocr failed|could not parse (?:the )?(?:pdf|document)/i.test(detail);
    const reference = randomUUID().slice(0, 8).toUpperCase();
    console.error("/api/templates/document-rebuild-analyze POST failed", {
      reference,
      stage,
      name: error instanceof Error ? error.name : "UnknownError",
      detail,
    });
    if (temporarilyUnavailable) return NextResponse.json({ error: "The AI service is temporarily unavailable or at its request limit. Please try again shortly.", code: "AI_TEMPORARILY_UNAVAILABLE", reference }, { status: 503 });
    if (timedOut) return NextResponse.json({ error: `Document processing timed out. Please try again. Reference: ${reference}.`, code: "DOCUMENT_PROCESSING_TIMEOUT", reference }, { status: 504 });
    if (outputLimit) return NextResponse.json({ error: `The AI response reached its output limit. Try a shorter document or split it into smaller parts. Reference: ${reference}.`, code: "DOCUMENT_OUTPUT_LIMIT", reference }, { status: 422 });
    if (unreadableSource) return NextResponse.json({ error: `We couldn't read enough of this document. Try a clearer PDF or photo. Reference: ${reference}.`, code: "DOCUMENT_SOURCE_UNREADABLE", reference }, { status: 422 });
    if (stage === "creating the document draft") return NextResponse.json({ error: `The file passed upload checks, but the AI couldn't finish creating a draft. Please retry. Reference: ${reference}.`, code: "DOCUMENT_DRAFT_GENERATION_FAILED", reference }, { status: 502 });
    return NextResponse.json({ error: `We couldn't complete document processing. Please try again. Reference: ${reference}.`, code: "DOCUMENT_PROCESSING_FAILED", reference }, { status: 500 });
  }
}
