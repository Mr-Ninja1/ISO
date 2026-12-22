import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isGeminiConfigured, getGeminiModelName } from "@/lib/ai/gemini";
import { ensureTenantPlan, getAiQuotaStatus, recordAiUsage } from "@/lib/tenantPlan";
import { generateRestrictedHtmlPromptDraft } from "@/lib/documents/htmlFormPrototype";

const requestSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(120),
  mode: z.enum(["create", "refine"]),
  prompt: z.string().trim().min(1).max(2000),
  answers: z.record(z.string(), z.string()).optional(),
  html: z.string().max(1_500_000).optional(),
});

export async function POST(req: Request) {
  if (!isGeminiConfigured()) return NextResponse.json({ error: "AI document generation is unavailable right now." }, { status: 503 });
  try {
    const parsed = requestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Describe the document or the change you want (up to 2,000 characters)." }, { status: 400 });
    const { tenantSlug, mode, prompt, answers, html } = parsed.data;
    if (mode === "refine" && !html?.trim()) return NextResponse.json({ error: "The draft is missing. Create a document first." }, { status: 400 });
    const auth = await authorizeDocumentRequest(req, tenantSlug, "forms.create");
    if ("response" in auth) return auth.response;
    const plan = await ensureTenantPlan(auth.supabase, auth.tenant.id as string);
    const quota = await getAiQuotaStatus(auth.supabase, auth.tenant.id as string, plan);
    if (!quota.allowed) return NextResponse.json({ error: `AI form limit reached (${quota.used}/${quota.limit}).`, code: "AI_QUOTA_EXCEEDED", quota }, { status: 402 });

    const result = await generateRestrictedHtmlPromptDraft({ prompt, answers, currentHtml: mode === "refine" ? html : undefined });
    if (result.status === "needs_clarification") return NextResponse.json(result);
    if (result.status === "rejected") return NextResponse.json(result);
    await recordAiUsage(auth.supabase, {
      tenantId: auth.tenant.id as string,
      userId: auth.user.id,
      usageKind: "form_ai_generate",
      metadata: { phase: mode === "refine" ? "html-prompt-refine" : "html-prompt-create", model: getGeminiModelName() },
    });
    return NextResponse.json({ status: "ready", document: result.document, summary: result.summary });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Could not create the document draft.";
    const temporarilyUnavailable = /high demand|overloaded|service unavailable|temporarily unavailable|resource exhausted|too many requests|rate limit/i.test(detail);
    console.error("/api/templates/prompt-draft POST failed", { message: detail });
    return NextResponse.json({ error: temporarilyUnavailable ? "The AI service is busy right now. Please try again shortly." : detail, ...(temporarilyUnavailable ? { code: "AI_TEMPORARILY_UNAVAILABLE" } : {}) }, { status: temporarilyUnavailable ? 503 : 422 });
  }
}
