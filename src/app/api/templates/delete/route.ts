import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseWithBearer } from "@/lib/supabase/routeClient";
import { getTemplateSchemaMeta } from "@/lib/templateVersioning";
import { hasPermission } from "@/lib/roleGate";
import { recordActivity } from "@/lib/activityTracker";
import { scheduleBrandSyncChange } from "@/lib/brandSync";
import { buildTemplateDeletePlan } from "@/lib/templateDelete";
import { isDocumentTemplate } from "@/types/documentForms";

function getBearerToken(req: Request) {
  const header = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1] || null;
}

const bodySchema = z.object({
  tenantSlug: z.string().min(1),
  templateId: z.string().uuid(),
});

export async function POST(req: Request) {
  try {
    const token = getBearerToken(req);
    if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const supabaseAuth = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } }
    );

    const {
      data: { user },
    } = await supabaseAuth.auth.getUser(token);

    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const json = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

    const { tenantSlug, templateId } = parsed.data;
    const sb = createSupabaseWithBearer(token);

    const { data: tenant, error: te } = await sb.from("tenants").select("id").eq("slug", tenantSlug).maybeSingle();

    if (te || !tenant) return NextResponse.json({ error: "Tenant not found" }, { status: 404 });

    const { data: membership, error: me } = await sb
      .from("tenant_members")
      .select("role")
      .eq("tenant_id", tenant.id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (me || !membership) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!hasPermission(membership.role, "forms.delete")) {
      return NextResponse.json({ error: "Insufficient role permissions" }, { status: 403 });
    }

    const { data: current, error: ce } = await sb
      .from("form_templates")
      .select("id, schema")
      .eq("id", templateId)
      .eq("tenant_id", tenant.id)
      .maybeSingle();

    if (ce || !current) return NextResponse.json({ error: "Template not found" }, { status: 404 });

    const { data: allTenantTemplates } = await sb.from("form_templates").select("id, schema").eq("tenant_id", tenant.id);
    const lineageTemplateIds = (allTenantTemplates || []).map((t) => ({ id: t.id as string, schema: t.schema as unknown }));

    const countsByTemplateId: Record<string, number> = {};
    for (const id of new Set(lineageTemplateIds.map((t) => t.id))) {
      const { count } = await sb
        .from("audit_logs")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenant.id)
        .eq("template_id", id);
      countsByTemplateId[id] = count ?? 0;
    }

    const plan = buildTemplateDeletePlan({
      templateId: current.id,
      allTemplates: lineageTemplateIds,
      countsByTemplateId,
    });

    const { lineageId, lineageTemplateIds: relatedTemplateIds, totalAuditRows } = plan;
    const relatedIds = new Set(relatedTemplateIds);
    const sourceStorageKeys = (allTenantTemplates || [])
      .filter((template) => relatedIds.has(template.id as string) && isDocumentTemplate(template.schema))
      .map((template) => (template.schema as { source?: { storageKey?: string } }).source?.storageKey)
      .filter((key): key is string => typeof key === "string" && key.startsWith(`${tenant.id}/templates/`));

    if (totalAuditRows > 0) {
      const { error: auditDeleteErr } = await sb.from("audit_logs").delete().in(
        "template_id",
        relatedTemplateIds
      );

      if (auditDeleteErr) {
        return NextResponse.json({ error: auditDeleteErr.message }, { status: 500 });
      }
    }

    for (const id of relatedTemplateIds) {
      scheduleBrandSyncChange({
        sourceTenantId: tenant.id as string,
        entityType: "form_template",
        entityId: id,
        changeType: "delete",
      });
    }

    for (const id of relatedTemplateIds) {
      await sb.from("form_templates").delete().eq("id", id);
    }

    if (sourceStorageKeys.length) {
      const { error: assetDeleteError } = await sb.storage.from("document-templates").remove(sourceStorageKeys);
      if (assetDeleteError) console.warn("Document template source cleanup failed after template deletion.");
    }

    await recordActivity(sb, {
      tenantId: tenant.id,
      userId: user.id,
      action: "template.delete",
      entityType: "FormTemplateLineage",
      entityId: lineageId,
      details: { deletedTemplateIds: relatedTemplateIds, deletedAuditRows: totalAuditRows },
    });

    return NextResponse.json({ deleted: relatedTemplateIds.length, deletedAuditRows: totalAuditRows });
  } catch (error: unknown) {
    console.error("/api/templates/delete POST error", error);
    const msg = error instanceof Error ? error.message : "Server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
