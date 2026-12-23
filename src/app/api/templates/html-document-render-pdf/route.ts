import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { renderHtmlDocumentPdf, warmHtmlDocumentPdfRenderer } from "@/lib/documents/htmlDocumentChromiumPdf";
import { sanitizeHtmlDocument } from "@/lib/documents/htmlDocumentTemplate";
import { isHtmlDocumentTemplate } from "@/types/htmlDocument";

export const runtime = "nodejs";
export const maxDuration = 45;

const fieldValueSchema = z.union([z.string().max(2_500_000), z.number(), z.boolean(), z.null()]);
const requestSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(120),
  templateId: z.string().uuid(),
  orientation: z.enum(["portrait", "landscape"]).optional(),
  warmOnly: z.boolean().default(false),
  values: z.record(z.string().max(80), fieldValueSchema).default({}),
  photoEvidence: z.array(z.string().startsWith("data:image/").max(2_500_000)).max(8).default([]),
}).strict();

export async function POST(req: Request) {
  const contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > 22 * 1024 * 1024) return NextResponse.json({ error: "This form has too much photo data to export at once." }, { status: 413 });
  const parsed = requestSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Some form values or attached photos could not be prepared for PDF export." }, { status: 400 });
  const { tenantSlug, templateId, values, photoEvidence } = parsed.data;
  const orientation = parsed.data.orientation;
  const payloadChars = Object.values(values).reduce<number>((total, value) => total + (typeof value === "string" ? value.length : 0), 0)
    + photoEvidence.reduce((total, photo) => total + photo.length, 0);
  if (payloadChars > 22 * 1024 * 1024) return NextResponse.json({ error: "This form has too much photo data to export at once." }, { status: 413 });
  const auth = await authorizeDocumentRequest(req, tenantSlug, "audit.submit");
  if ("response" in auth) return auth.response;

  if (parsed.data.warmOnly) {
    try {
      await warmHtmlDocumentPdfRenderer();
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    } catch (reason) {
      console.error("/api/templates/html-document-render-pdf warmup failed", {
        tenantId: auth.tenant.id,
        message: reason instanceof Error ? reason.message : "Unknown error",
      });
      return NextResponse.json({ error: "PDF export is temporarily unavailable." }, { status: 503 });
    }
  }

  const { data: template, error } = await auth.supabase.from("form_templates")
    .select("id,title,schema").eq("id", templateId).eq("tenant_id", auth.tenant.id).maybeSingle();
  if (error || !template || !isHtmlDocumentTemplate(template.schema)) {
    return NextResponse.json({ error: "The saved HTML document was not found." }, { status: 404 });
  }

  try {
    const safeDocument = sanitizeHtmlDocument(template.schema.html, template.title, template.schema.orientation);
    const pdf = await renderHtmlDocumentPdf({
      html: safeDocument.html,
      orientation: orientation || safeDocument.orientation,
      values,
      photoEvidence,
    });
    if (!pdf.byteLength || pdf.byteLength > 20 * 1024 * 1024) return NextResponse.json({ error: "The completed PDF is too large to submit." }, { status: 413 });
    const bytes = new Uint8Array(pdf.byteLength);
    bytes.set(pdf);
    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "no-store",
      },
    });
  } catch (reason) {
    const detail = reason instanceof Error ? reason.message : "Unknown error";
    console.error("/api/templates/html-document-render-pdf POST failed", {
      templateId,
      tenantId: auth.tenant.id,
      message: detail,
    });
    return NextResponse.json({ error: "Could not generate a print-quality PDF right now. Your saved draft is safe; please try again." }, { status: 503 });
  }
}
