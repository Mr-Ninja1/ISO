import { NextResponse } from "next/server";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { archiveQueuedDocumentPdfs } from "@/lib/runDocumentPdfQueue";
import { decryptArchiveCredential } from "@/lib/googleDriveArchive";
import { archiveTenantSubmissions, LEGACY_FORM_BACKUP_GRACE_DAYS } from "@/lib/runGoogleDriveArchival";

function authorizeCron(req: Request): boolean {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const header = req.headers.get("authorization") || "";
  const bearer = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const querySecret = new URL(req.url).searchParams.get("secret")?.trim();
  return bearer === secret || querySecret === secret;
}

/** Daily maintenance: purge expired logs, AI memory, old snapshots. Call from Azure Logic App / cron. */
export async function POST(req: Request) {
  if (!authorizeCron(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const svc = createServiceRoleSupabase();
  if (!svc) {
    return NextResponse.json({ error: "Service role is not configured" }, { status: 500 });
  }

  try {
    const { data: purgeRows, error: purgeErr } = await svc.rpc("iso_purge_expired_data", {
      p_tenant_id: null,
    });
    if (purgeErr) {
      return NextResponse.json({ error: purgeErr.message }, { status: 500 });
    }

    const { error: refreshErr } = await svc.rpc("iso_refresh_tenant_storage_usage", {
      p_tenant_id: null,
    });

    const { data: connectedTenants } = await svc.from("tenant_google_drive_archives")
      .select("tenant_id,refresh_token_encrypted,last_archived_at,last_error").order("connected_at", { ascending: true });
    const driveArchival: Array<{ tenantId: string; formPackages?: number; queuedFormPackages?: number; legacyPdfs?: number; queuedLegacyPdfs?: number; error?: string }> = [];
    for (const connected of connectedTenants || []) {
      const tenantId = connected.tenant_id as string;
      const lastRun = connected.last_archived_at ? new Date(connected.last_archived_at as string).getTime() : 0;
      if (!connected.last_error && lastRun && Date.now() - lastRun < 24 * 60 * 60 * 1000) continue;
      try {
        let formPackages = 0;
        let formBatches = 0;
        let formBatch: Awaited<ReturnType<typeof archiveTenantSubmissions>>;
        do {
          formBatch = await archiveTenantSubmissions(svc, tenantId, LEGACY_FORM_BACKUP_GRACE_DAYS);
          formPackages += formBatch.archived;
          formBatches += 1;
        } while (formBatch.archived >= 10 && formBatches < 100);

        const refreshToken = decryptArchiveCredential(connected.refresh_token_encrypted as string);
        let legacyPdfs = 0;
        let queuedLegacyPdfs = 0;
        let pdfBatches = 0;
        let pdfBatch: Awaited<ReturnType<typeof archiveQueuedDocumentPdfs>>;
        do {
          pdfBatch = await archiveQueuedDocumentPdfs(svc, tenantId, refreshToken);
          legacyPdfs += pdfBatch.uploaded;
          queuedLegacyPdfs += pdfBatch.failed;
          pdfBatches += 1;
        } while (pdfBatch.queued >= 25 && pdfBatch.failed === 0 && pdfBatches < 40);

        const morePending = (formBatches >= 100 && formBatch.archived >= 10) || (pdfBatches >= 40 && pdfBatch.queued >= 25 && pdfBatch.failed === 0);
        if (!morePending && queuedLegacyPdfs === 0) {
          await svc.from("tenant_google_drive_archives").update({ last_archived_at: new Date().toISOString(), last_error: null }).eq("tenant_id", tenantId);
        } else {
          await svc.from("tenant_google_drive_archives").update({ last_error: "More backups remain queued and will retry during the next maintenance run." }).eq("tenant_id", tenantId);
        }
        driveArchival.push({ tenantId, formPackages, legacyPdfs, queuedLegacyPdfs, ...(morePending ? { error: "More eligible backups remain queued." } : {}) });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Google Drive archival failed";
        await svc.from("tenant_google_drive_archives").update({ last_error: message }).eq("tenant_id", tenantId);
        driveArchival.push({ tenantId, error: message });
      }
    }

    const summary = Array.isArray(purgeRows) && purgeRows[0] ? purgeRows[0] : purgeRows;

    return NextResponse.json({
      ok: true,
      purge: summary,
      storageRefreshError: refreshErr?.message || null,
      driveArchival,
      ranAt: new Date().toISOString(),
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function GET(req: Request) {
  return POST(req);
}
