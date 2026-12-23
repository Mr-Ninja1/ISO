import type { SupabaseClient } from "@supabase/supabase-js";
import { archiveAudit, decryptArchiveCredential, type ArchivedAudit } from "@/lib/googleDriveArchive";

export const LEGACY_FORM_BACKUP_GRACE_DAYS = 7;

export async function archiveTenantSubmissions(svc: SupabaseClient, tenantId: string, archiveAfterDays: number) {
  const { data: integration, error: integrationError } = await svc.from("tenant_google_drive_archives")
    .select("refresh_token_encrypted").eq("tenant_id", tenantId).maybeSingle();
  if (integrationError) throw new Error(integrationError.message);
  if (!integration) return { archived: 0, skipped: true };
  const refreshToken = decryptArchiveCredential(integration.refresh_token_encrypted as string);
  const cutoff = new Date(Date.now() - archiveAfterDays * 86400_000).toISOString();
  const { data: tenant } = await svc.from("tenants").select("name,slug").eq("id", tenantId).maybeSingle();
  const { data: alreadyArchived } = await svc.from("audit_archives").select("id").eq("tenant_id", tenantId);
  const archivedIds = new Set((alreadyArchived || []).map((row) => row.id as string));
  const selectedColumns = "id,tenant_id,template_id,status,created_at,updated_at,submitted_at,payload,form_templates(title,schema)";
  const [htmlResult, legacyResult] = await Promise.all([
    svc.from("audit_logs").select(selectedColumns).eq("tenant_id", tenantId).eq("status", "SUBMITTED")
      .not("payload->__htmlDocumentSchemaSnapshot", "is", null)
      .order("submitted_at", { ascending: true }).limit(10),
    svc.from("audit_logs").select(selectedColumns).eq("tenant_id", tenantId).eq("status", "SUBMITTED")
      .lt("submitted_at", cutoff)
      .order("submitted_at", { ascending: true }).limit(10),
  ]);
  const error = htmlResult.error || legacyResult.error;
  const candidateMap = new Map<string, Record<string, unknown>>();
  for (const item of [...(htmlResult.data || []), ...(legacyResult.data || [])]) candidateMap.set(item.id as string, item as Record<string, unknown>);
  const candidates = [...candidateMap.values()].sort((a, b) => String(a.submitted_at || "").localeCompare(String(b.submitted_at || "")));
  if (error) throw new Error(error.message);
  let archived = 0;
  const isHtmlDocumentCandidate = (candidate: Record<string, unknown>) => {
    const templateRaw = candidate.form_templates as { schema?: unknown } | { schema?: unknown }[] | null;
    const template = Array.isArray(templateRaw) ? templateRaw[0] : templateRaw;
    const templateSchema = template?.schema as { format?: unknown } | null;
    const payload = candidate.payload && typeof candidate.payload === "object" && !Array.isArray(candidate.payload)
      ? candidate.payload as Record<string, unknown>
      : {};
    const snapshot = payload.__htmlDocumentSchemaSnapshot as { format?: unknown } | undefined;
    return templateSchema?.format === "html-document-v1" || snapshot?.format === "html-document-v1";
  };
  const eligible = candidates.filter((candidate) =>
    !archivedIds.has(candidate.id as string) && (isHtmlDocumentCandidate(candidate) || Boolean(candidate.submitted_at && candidate.submitted_at < cutoff))
  ).sort((a, b) => {
    const htmlPriority = Number(isHtmlDocumentCandidate(b)) - Number(isHtmlDocumentCandidate(a));
    return htmlPriority || String(a.submitted_at || "").localeCompare(String(b.submitted_at || ""));
  }).slice(0, 10);
  for (const candidate of eligible) {
    if (archivedIds.has(candidate.id as string)) continue;
    const templateRaw = candidate.form_templates as { title?: string; schema?: unknown } | { title?: string; schema?: unknown }[] | null;
    const template = Array.isArray(templateRaw) ? templateRaw[0] : templateRaw;
    const rawPayload = candidate.payload && typeof candidate.payload === "object" && !Array.isArray(candidate.payload)
      ? candidate.payload as Record<string, unknown>
      : {};
    const payloadSchema = rawPayload.__htmlDocumentSchemaSnapshot;
    const snapshotTitle = payloadSchema && typeof payloadSchema === "object" && !Array.isArray(payloadSchema)
      ? (payloadSchema as { title?: unknown }).title
      : null;
    const archivedPayload = { ...rawPayload };
    delete archivedPayload.__htmlDocumentSchemaSnapshot;
    const row: ArchivedAudit = {
      id: candidate.id as string, tenant_id: tenantId, template_id: candidate.template_id as string,
      status: candidate.status as string, created_at: candidate.created_at as string,
      updated_at: candidate.updated_at as string, submitted_at: candidate.submitted_at as string,
      payload: archivedPayload,
      template_title: typeof snapshotTitle === "string" && snapshotTitle.trim() ? snapshotTitle : template?.title || "Form",
      template_schema: payloadSchema || template?.schema,
      workspace_name: tenant?.name && tenant?.slug
        ? `${tenant.name} (${tenant.slug})`
        : String(tenant?.slug || tenant?.name || tenantId),
    };
    await archiveAudit(svc, tenantId, refreshToken, row);
    archived += 1;
  }
  await svc.from("tenant_google_drive_archives").update({ last_archived_at: new Date().toISOString(), last_error: null }).eq("tenant_id", tenantId);
  return { archived, skipped: false };
}
