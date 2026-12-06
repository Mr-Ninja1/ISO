import { NextResponse } from "next/server";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentTemplate } from "@/types/documentForms";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const tenantSlug = url.searchParams.get("tenantSlug")?.trim() || "";
  const templateId = url.searchParams.get("templateId")?.trim() || "";
  if (!tenantSlug || !templateId) return NextResponse.json({ error: "tenantSlug and templateId are required." }, { status: 400 });

  const auth = await authorizeDocumentRequest(req, tenantSlug, "audit.view");
  if ("response" in auth) return auth.response;

  const { data: template, error } = await auth.supabase.from("form_templates")
    .select("id,schema").eq("id", templateId).eq("tenant_id", auth.tenant.id).maybeSingle();
  if (error || !template || !isDocumentTemplate(template.schema) || !template.schema.source) {
    return NextResponse.json({ error: "Document template not found." }, { status: 404 });
  }

  const expectedPrefix = `${auth.tenant.id}/templates/${templateId}/`;
  if (!template.schema.source.storageKey.startsWith(expectedPrefix)) {
    return NextResponse.json({ error: "Document source is not available." }, { status: 403 });
  }
  const { data, error: signError } = await auth.supabase.storage
    .from("document-templates")
    .createSignedUrl(template.schema.source.storageKey, 300);
  if (signError || !data?.signedUrl) {
    return NextResponse.json({ error: "Could not open the source PDF." }, { status: 500 });
  }
  return NextResponse.json({ signedUrl: data.signedUrl, expiresIn: 300 });
}
