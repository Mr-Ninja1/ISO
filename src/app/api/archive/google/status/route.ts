import { NextResponse } from "next/server";
import { getBearerToken, getRouteUser } from "@/lib/supabase/routeAuth";
import { hasPermission } from "@/lib/roleGate";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { decryptArchiveCredential } from "@/lib/googleDriveArchive";
import { archiveQueuedDocumentPdfs } from "@/lib/runDocumentPdfQueue";
import { archiveTenantSubmissions, LEGACY_FORM_BACKUP_GRACE_DAYS } from "@/lib/runGoogleDriveArchival";

async function context(req: Request) {
  const token = getBearerToken(req);
  if (!token) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { user, supabase } = await getRouteUser(token);
  if (!user || !supabase) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const slug = new URL(req.url).searchParams.get("tenantSlug")?.trim();
  if (!slug) return { response: NextResponse.json({ error: "tenantSlug is required" }, { status: 400 }) };
  const { data: tenant } = await supabase.from("tenants").select("id").eq("slug", slug).maybeSingle();
  if (!tenant) return { response: NextResponse.json({ error: "Tenant not found" }, { status: 404 }) };
  const { data: member } = await supabase.from("tenant_members").select("role").eq("tenant_id", tenant.id).eq("user_id", user.id).maybeSingle();
  if (!member) return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  const svc = createServiceRoleSupabase();
  if (!svc) return { response: NextResponse.json({ error: "Server storage is not configured" }, { status: 500 }) };
  return { user, tenantId: tenant.id as string, role: member.role, svc };
}

export async function GET(req: Request) {
  const ctx = await context(req);
  if ("response" in ctx) return ctx.response;
  const [{ data: integration }, { count: pdfCount }, { count: formCount }] = await Promise.all([
    ctx.svc.from("tenant_google_drive_archives").select("google_email,connected_at,last_archived_at,last_error").eq("tenant_id", ctx.tenantId).maybeSingle(),
    ctx.svc.from("document_submission_archives").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenantId).eq("status", "uploaded"),
    ctx.svc.from("audit_archives").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenantId),
  ]);
  const lastError = String(integration?.last_error || "");
  return NextResponse.json({ connected: Boolean(integration), requiresReconnect: /invalid_grant|authorization expired|revoked|reconnect/i.test(lastError), canManage: hasPermission(ctx.role, "brand.manage"), email: integration?.google_email || null, connectedAt: integration?.connected_at || null, lastArchivedAt: integration?.last_archived_at || null, lastError: integration?.last_error || null, archivedCount: formCount || 0, archivedPdfCount: pdfCount || 0 });
}

export async function POST(req: Request) {
  const ctx = await context(req);
  if ("response" in ctx) return ctx.response;
  if (!hasPermission(ctx.role, "brand.manage")) return NextResponse.json({ error: "Brand admin permission required" }, { status: 403 });
  const { data: integration, error: integrationError } = await ctx.svc.from("tenant_google_drive_archives")
    .select("refresh_token_encrypted").eq("tenant_id", ctx.tenantId).maybeSingle();
  if (integrationError) return NextResponse.json({ error: integrationError.message }, { status: 500 });
  if (!integration?.refresh_token_encrypted) return NextResponse.json({ error: "Connect Google Drive before archiving submitted forms." }, { status: 409 });
  try {
    let archived = 0;
    let formBatches = 0;
    let formBatch: Awaited<ReturnType<typeof archiveTenantSubmissions>>;
    do {
      formBatch = await archiveTenantSubmissions(ctx.svc, ctx.tenantId, LEGACY_FORM_BACKUP_GRACE_DAYS);
      archived += formBatch.archived;
      formBatches += 1;
    } while (formBatch.archived >= 10 && formBatches < 100);

    const refreshToken = decryptArchiveCredential(integration.refresh_token_encrypted as string);
    let uploadedPdfs = 0;
    let failedPdfs = 0;
    let queuedPdfs = 0;
    const pdfErrors: string[] = [];
    let pdfBatches = 0;
    let pdfBatch: Awaited<ReturnType<typeof archiveQueuedDocumentPdfs>>;
    do {
      pdfBatch = await archiveQueuedDocumentPdfs(ctx.svc, ctx.tenantId, refreshToken, undefined, { includeRecent: true });
      uploadedPdfs += pdfBatch.uploaded;
      failedPdfs += pdfBatch.failed;
      queuedPdfs += pdfBatch.queued;
      pdfErrors.push(...pdfBatch.errors);
      pdfBatches += 1;
    } while (pdfBatch.queued >= 25 && pdfBatch.failed === 0 && pdfBatches < 40);

    const lastError = failedPdfs ? `${failedPdfs} legacy PDF upload(s) failed: ${pdfErrors[0] || "They remain queued for retry."}` : null;
    await ctx.svc.from("tenant_google_drive_archives").update({
      last_archived_at: new Date().toISOString(),
      last_error: lastError,
    }).eq("tenant_id", ctx.tenantId);
    return NextResponse.json({
      ok: true,
      archived,
      uploadedPdfs,
      failedPdfs,
      queuedPdfs,
      pdfErrors,
      moreWaiting: formBatches >= 100 || (pdfBatches >= 40 && pdfBatch.queued >= 25 && pdfBatch.failed === 0),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google Drive archival failed";
    await ctx.svc.from("tenant_google_drive_archives").update({ last_error: message }).eq("tenant_id", ctx.tenantId);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function DELETE(req: Request) {
  const ctx = await context(req);
  if ("response" in ctx) return ctx.response;
  if (!hasPermission(ctx.role, "brand.manage")) return NextResponse.json({ error: "Brand admin permission required" }, { status: 403 });
  const { error } = await ctx.svc.from("tenant_google_drive_archives").delete().eq("tenant_id", ctx.tenantId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
