import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeTemplateSchema, withTemplateSchemaMeta } from "@/lib/templateVersioning";
import { recordActivity } from "@/lib/activityTracker";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentImportEnabled } from "@/lib/documents/featureFlag";
import { validateDocumentTemplate } from "@/lib/documents/documentSchema";
import { validateSourceDocument } from "@/lib/ai/sourceDocument";

const requestSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(250),
  categoryId: z.string().uuid().nullable().optional(),
  schema: z.unknown(),
}).strict();
const categorySchema = z.string().uuid().nullable();

export async function POST(req: Request) {
  if (!isDocumentImportEnabled()) return NextResponse.json({ error: "Document import is not enabled." }, { status: 404 });
  try {
    const form = await req.formData();
    const tenantSlug = String(form.get("tenantSlug") || "").trim();
    const title = String(form.get("title") || "").trim();
    const categoryResult = categorySchema.safeParse(form.get("categoryId") ? String(form.get("categoryId")) : null);
    const schemaRaw = form.get("schema");
    const file = form.get("file");
    const request = requestSchema.safeParse({ tenantSlug, title, categoryId: form.get("categoryId") ? String(form.get("categoryId")) : null, schema: typeof schemaRaw === "string" ? JSON.parse(schemaRaw) : null });
    if (!request.success || !categoryResult.success || !(file instanceof File)) return NextResponse.json({ error: "Review the form details and try saving again." }, { status: 400 });
    const parsedFile = validateSourceDocument(file);
    if (!parsedFile.ok) return NextResponse.json({ error: parsedFile.error }, { status: 400 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const header = bytes.slice(0, 8);
    const validSource = parsedFile.mimeType === "application/pdf"
      ? new TextDecoder().decode(header.slice(0, 5)) === "%PDF-"
      : parsedFile.mimeType === "image/jpeg"
        ? header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
        : header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47 && header[4] === 0x0d && header[5] === 0x0a && header[6] === 0x1a && header[7] === 0x0a;
    if (!validSource) return NextResponse.json({ error: "The uploaded file does not match its PDF or image type." }, { status: 400 });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { tenantSlug: parsedTenantSlug, title: parsedTitle, categoryId, schema: schemaValue } = request.data;
    const pending = validateDocumentTemplate(schemaValue);
    if (pending.mode !== "rebuild" || !pending.htmlForm || pending.source?.sha256 !== sha256) {
      return NextResponse.json({ error: "A completed form is required before saving." }, { status: 400 });
    }
    const auth = await authorizeDocumentRequest(req, parsedTenantSlug, "forms.create");
    if ("response" in auth) return auth.response;

    if (categoryId) {
      const { data: category } = await auth.supabase.from("categories").select("id")
        .eq("id", categoryId).eq("tenant_id", auth.tenant.id).maybeSingle();
      if (!category) return NextResponse.json({ error: "Folder not found." }, { status: 404 });
    }

    const { data: existingTemplates } = await auth.supabase.from("form_templates").select("id,title,schema,updated_at,category_id").eq("tenant_id", auth.tenant.id);
    const existing = (existingTemplates || []).find((row) => {
      const schema = row.schema as { format?: unknown; mode?: unknown; source?: { sha256?: unknown; instructionHash?: unknown } } | null;
      return schema?.format === "document-v1" && schema.mode === "rebuild" && schema.source?.sha256 === sha256 && schema.source?.instructionHash === pending.source?.instructionHash;
    });
    if (existing) return NextResponse.json({
      templateId: existing.id,
      title: existing.title,
      schema: existing.schema,
      updatedAt: existing.updated_at,
      categoryId: existing.category_id,
      tenant: { slug: auth.tenant.slug, name: auth.tenant.name, logoUrl: auth.tenant.logo_url },
      reused: true,
    });

    const templateId = randomUUID();
    const extension = parsedFile.mimeType === "application/pdf" ? "pdf" : parsedFile.mimeType === "image/jpeg" ? "jpg" : "png";
    const storageKey = `${auth.tenant.id}/templates/${templateId}/source.${extension}`;
    const { error: uploadError } = await auth.supabase.storage.from("document-templates").upload(storageKey, bytes, {
      contentType: parsedFile.mimeType,
      upsert: false,
    });
    if (uploadError) return NextResponse.json({ error: `Could not store the source document: ${uploadError.message}` }, { status: 500 });
    const complete = validateDocumentTemplate({
      ...pending,
      title: parsedTitle,
      source: {
        ...pending.source,
        storageKey,
        fileName: (file.name || `source.${extension}`).replace(/[<>]/g, "_").slice(0, 250),
      },
    });
    const normalized = normalizeTemplateSchema(complete, parsedTitle);
    const schema = withTemplateSchemaMeta(normalized, {
      lineageId: templateId,
      templateVersion: 1,
      isLive: true,
    }, parsedTitle);
    const { data: savedTemplate, error } = await auth.supabase.from("form_templates").insert({
      id: templateId,
      tenant_id: auth.tenant.id,
      category_id: categoryId ?? null,
      title: parsedTitle,
      is_standard: false,
      schema,
    }).select("id,title,schema,updated_at,category_id").single();
    if (error || !savedTemplate) {
      await auth.supabase.storage.from("document-templates").remove([storageKey]);
      return NextResponse.json({ error: error?.message || "Could not save the form." }, { status: 500 });
    }

    await recordActivity(auth.supabase, {
      tenantId: auth.tenant.id as string,
      userId: auth.user.id,
      action: "template.create",
      entityType: "FormTemplate",
      entityId: templateId,
      details: { title: parsedTitle, categoryId: categoryId ?? null, format: "document-v1", mode: "rebuild" },
    });
    return NextResponse.json({
      templateId,
      title: parsedTitle,
      schema: savedTemplate.schema,
      updatedAt: savedTemplate.updated_at,
      categoryId: savedTemplate.category_id,
      tenant: { slug: auth.tenant.slug, name: auth.tenant.name, logoUrl: auth.tenant.logo_url },
    });
  } catch (error: unknown) {
    console.error("/api/templates/document-rebuild-create POST failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return NextResponse.json({ error: "We couldn't save the form. Review the details and try again." }, { status: 400 });
  }
}
