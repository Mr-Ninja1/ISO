import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { isGeminiConfigured, getGeminiModelName } from "@/lib/ai/gemini";
import { validateSourceDocument } from "@/lib/ai/sourceDocument";
import { ensureTenantPlan, getAiQuotaStatus, recordAiUsage } from "@/lib/tenantPlan";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentImportEnabled } from "@/lib/documents/featureFlag";
import { generateHtmlFormFromDocument } from "@/lib/documents/htmlFormAi";
import { validateDocumentTemplate } from "@/lib/documents/documentSchema";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  if (!isDocumentImportEnabled()) return NextResponse.json({ error: "Document import is not enabled." }, { status: 404 });
  if (!isGeminiConfigured()) return NextResponse.json({ error: "Gemini is not configured." }, { status: 503 });
  let stage = "reading request";
  try {
    const form = await req.formData();
    const tenantSlug = String(form.get("tenantSlug") || "").trim();
    const file = form.get("file");
    if (!tenantSlug || !(file instanceof File)) return NextResponse.json({ error: "Choose a document before continuing." }, { status: 400 });
    const source = validateSourceDocument(file);
    if (!source.ok) return NextResponse.json({ error: source.error }, { status: 400 });
    const sourceBytes = new Uint8Array(await file.arrayBuffer());
    const header = sourceBytes.slice(0, 8);
    const validSource = source.mimeType === "application/pdf"
      ? new TextDecoder().decode(header.slice(0, 5)) === "%PDF-"
      : source.mimeType === "image/jpeg"
        ? header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
        : header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47 && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
    if (!validSource) return NextResponse.json({ error: "The uploaded file does not match its PDF or image type." }, { status: 400 });
    const sha256 = createHash("sha256").update(sourceBytes).digest("hex");

    stage = "checking workspace access";
    const auth = await authorizeDocumentRequest(req, tenantSlug, "forms.create");
    if ("response" in auth) return auth.response;
    const { data: existingTemplates } = await auth.supabase.from("form_templates").select("id,title,schema,updated_at,category_id").eq("tenant_id", auth.tenant.id);
    const existing = (existingTemplates || []).find((row) => {
      const schema = row.schema as { format?: unknown; mode?: unknown; source?: { sha256?: unknown } } | null;
      return schema?.format === "document-v1" && schema.mode === "rebuild" && schema.source?.sha256 === sha256;
    });
    if (existing) return NextResponse.json({
      reused: true,
      templateId: existing.id,
      title: existing.title,
      schema: existing.schema,
      updatedAt: existing.updated_at,
      categoryId: existing.category_id,
      tenant: { slug: auth.tenant.slug, name: auth.tenant.name, logoUrl: auth.tenant.logo_url },
    });
    stage = "checking workspace plan";
    const plan = await ensureTenantPlan(auth.supabase, auth.tenant.id as string);
    const quota = await getAiQuotaStatus(auth.supabase, auth.tenant.id as string, plan);
    if (!quota.allowed) return NextResponse.json({ error: `AI form limit reached (${quota.used}/${quota.limit}).`, code: "AI_QUOTA_EXCEEDED", quota }, { status: 402 });

    stage = "building the editable form from the document";
    const { htmlForm, reviewNotes } = await generateHtmlFormFromDocument(file);
    const pageSize = htmlForm.pageOrientation === "landscape"
      ? { widthPt: 841.89, heightPt: 595.28 }
      : { widthPt: 595.28, heightPt: 841.89 };
    const pages = htmlForm.pages.map((_, index) => ({ page: index + 1, ...pageSize }));
    const template = validateDocumentTemplate({
      format: "document-v1",
      version: 1,
      title: htmlForm.meta.title,
      mode: "rebuild",
      htmlForm,
      source: {
        kind: source.mimeType === "application/pdf" ? "pdf" : "image",
        mimeType: source.mimeType,
        storageKey: "pending",
        fileName: (file.name || "source-document").replace(/[<>]/g, "_").slice(0, 250),
        sha256,
        pages,
      },
      pages,
      fields: [],
      tables: [],
    });

    await recordAiUsage(auth.supabase, {
      tenantId: auth.tenant.id as string,
      userId: auth.user.id,
      usageKind: "form_ai_generate",
      metadata: { phase: "document-html-rebuild", model: getGeminiModelName(), mimeType: source.mimeType, pageCount: pages.length },
    });
    return NextResponse.json({ template, reviewNotes, model: getGeminiModelName() });
  } catch (error: unknown) {
    const message = "We couldn't build the form from this document. Try a clearer PDF or photo.";
    console.error("/api/templates/document-rebuild-analyze POST failed", {
      stage,
      name: error instanceof Error ? error.name : "UnknownError",
      message,
      detail: error instanceof Error ? error.message : "Unknown error",
      stack: error instanceof Error ? error.stack : undefined,
    });
    return NextResponse.json({ error: message }, { status: 422 });
  }
}
