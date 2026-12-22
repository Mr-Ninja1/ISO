import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { sanitizeHtmlDocument } from "@/lib/documents/htmlDocumentTemplate";
import { normalizeTemplateSchema, withTemplateSchemaMeta } from "@/lib/templateVersioning";
import { recordActivity } from "@/lib/activityTracker";
import { scheduleBrandSyncChange } from "@/lib/brandSync";

const requestSchema = z.object({
  tenantSlug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(250),
  orientation: z.enum(["portrait", "landscape"]),
  html: z.string().min(1).max(1_500_000),
  categoryId: z.string().uuid().nullable().optional(),
}).strict();

export async function POST(req: Request) {
  try {
    const parsed = requestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Review the document title and draft, then try again." }, { status: 400 });
    const { tenantSlug, title, orientation, html, categoryId } = parsed.data;
    const auth = await authorizeDocumentRequest(req, tenantSlug, "forms.create");
    if ("response" in auth) return auth.response;
    if (categoryId) {
      const { data: category } = await auth.supabase.from("categories").select("id")
        .eq("id", categoryId).eq("tenant_id", auth.tenant.id).maybeSingle();
      if (!category) return NextResponse.json({ error: "Folder not found." }, { status: 404 });
    }

    const document = sanitizeHtmlDocument(html, title, orientation);
    const templateId = randomUUID();
    const normalized = normalizeTemplateSchema(document, title);
    const schema = withTemplateSchemaMeta(normalized, { lineageId: templateId, templateVersion: 1, isLive: true }, title);
    const { data: saved, error } = await auth.supabase.from("form_templates").insert({
      id: templateId,
      tenant_id: auth.tenant.id,
      category_id: categoryId ?? null,
      title,
      is_standard: false,
      schema,
    }).select("id,title,schema,updated_at,category_id").single();
    if (error || !saved) return NextResponse.json({ error: error?.message || "Could not save the document." }, { status: 500 });

    await recordActivity(auth.supabase, {
      tenantId: auth.tenant.id as string,
      userId: auth.user.id,
      action: "template.create",
      entityType: "FormTemplate",
      entityId: templateId,
      details: { title, categoryId: categoryId ?? null, format: "html-document-v1", fieldCount: document.fields.length },
    });
    scheduleBrandSyncChange({ sourceTenantId: auth.tenant.id as string, entityType: "form_template", entityId: templateId, changeType: "create" });
    return NextResponse.json({
      templateId,
      title,
      schema: saved.schema,
      updatedAt: saved.updated_at,
      categoryId: saved.category_id,
      tenant: { slug: auth.tenant.slug, name: auth.tenant.name, logoUrl: auth.tenant.logo_url },
    });
  } catch (error) {
    console.error("/api/templates/html-document-create POST failed", { message: error instanceof Error ? error.message : "Unknown error" });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not save the document." }, { status: 400 });
  }
}
