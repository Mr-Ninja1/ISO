"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { GoogleDriveMark } from "@/components/GoogleDriveMark";
import { useAuth } from "@/components/AuthProvider";
import { apiUrl } from "@/lib/client/apiBase";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";

type DriveStatus = { connected: boolean; requiresReconnect?: boolean; canManage: boolean; email: string | null; lastArchivedAt: string | null; lastError: string | null; archivedCount: number; archivedPdfCount?: number };

export function GoogleDriveArchiveSettings({ tenantSlug }: { tenantSlug: string }) {
  const { session } = useAuth();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const token = session?.access_token || "";

  const load = useCallback(async () => {
    if (!token || !tenantSlug) return;
    const response = await fetch(apiUrl(`/api/archive/google/status?tenantSlug=${encodeURIComponent(tenantSlug)}`), { headers: { Authorization: `Bearer ${token}` } });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Could not load archive settings");
    setStatus(json as DriveStatus);
  }, [token, tenantSlug]);

  useEffect(() => { void load().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Could not load archive settings")); }, [load]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("drive");
    if (result) setMessage(result === "connected" ? "Google Drive connected for this workspace. Submitted form data will back up there." : result === "denied" ? "Google Drive access was cancelled." : "Google Drive could not be connected. Check the server configuration and try again.");
  }, []);

  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(apiUrl(path), { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Request failed");
    return json;
  }

  async function connect() {
    setBusy(true); setMessage("");
    try {
      const native = isCapacitorNativeApp();
      const json = await request(`/api/archive/google/connect?tenantSlug=${encodeURIComponent(tenantSlug)}${native ? "&native=1" : ""}`);
      if (!native) {
        window.location.assign(json.authorizationUrl);
        return;
      }
      const [{ App }, { Browser }] = await Promise.all([
        import("@capacitor/app"),
        import("@capacitor/browser"),
      ]);
      let handled = false;
      let listener: Awaited<ReturnType<typeof App.addListener>> | null = null;
      listener = await App.addListener("appUrlOpen", ({ url }) => {
        let callback: URL;
        try { callback = new URL(url); } catch { return; }
        if (callback.protocol !== "com.isogrid.app:" || callback.hostname !== "drive" || callback.pathname !== "/callback") return;
        handled = true;
        void listener?.remove();
        void Browser.close().catch(() => {});
        const result = callback.searchParams.get("result");
        setMessage(result === "connected" ? "Google Drive connected." : result === "denied" ? "Google Drive access was cancelled." : "Google Drive could not be connected. Try again.");
        setBusy(false);
        void load().catch(() => {});
      });
      await Browser.open({ url: json.authorizationUrl });
      window.setTimeout(() => {
        if (!handled) {
          void listener?.remove();
          setBusy(false);
        }
      }, 5 * 60_000);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not connect Google Drive"); setBusy(false); }
  }

  async function disconnect() {
    setBusy(true); setMessage("");
    try { await request(`/api/archive/google/status?tenantSlug=${encodeURIComponent(tenantSlug)}`, { method: "DELETE" }); setMessage("Google Drive disconnected. Existing archives remain in Drive and can no longer be loaded in this app until reconnected."); await load(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Could not disconnect Google Drive"); }
    finally { setBusy(false); }
  }

  async function archiveNow() {
    setBusy(true); setMessage("");
    try {
      const result = await request(`/api/archive/google/status?tenantSlug=${encodeURIComponent(tenantSlug)}`, { method: "POST" });
      const formCount = Number(result.archived || 0);
      const uploadedPdfs = Number(result.uploadedPdfs || 0);
      const failedPdfs = Number(result.failedPdfs || 0);
      const outcomes = [
        formCount ? `${formCount} form data backup${formCount === 1 ? "" : "s"}` : "",
        uploadedPdfs ? `${uploadedPdfs} submitted PDF${uploadedPdfs === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      setMessage([
        outcomes.length ? `Backed up ${outcomes.join(" and ")} to Google Drive.` : "No submitted forms were waiting for backup.",
        failedPdfs ? `${failedPdfs} PDF${failedPdfs === 1 ? " was" : "s were"} not uploaded and will retry. ${Array.isArray(result.pdfErrors) ? result.pdfErrors[0] || "" : ""}` : "",
      ].filter(Boolean).join(" "));
      await load();
      window.dispatchEvent(new Event("audits-cache-invalidated"));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not archive forms"); }
    finally { setBusy(false); }
  }

  return (
    <section className="rounded-xl border border-foreground/15 bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><GoogleDriveMark className="h-6 w-6" /><h3 className="text-sm font-semibold">Google Drive form data backup</h3></div>
          <p className="mt-1 max-w-2xl text-xs text-foreground/65">Submitted form data, its template version, signatures and evidence are backed up to this workspace Drive. Backups are organised by workspace and submission date. After Drive confirms a backup, ISO Pro keeps a small index so members can restore it on another device. PDF export remains a separate download.</p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex h-8 items-center gap-1 rounded-md border border-foreground/15 px-2 text-xs"><RefreshCw className="h-3 w-3" />Refresh</button>
      </div>
      {!status ? <div className="mt-4 flex items-center gap-2 text-xs text-foreground/60"><Loader2 className="h-4 w-4 animate-spin" />Loading archive status…</div> : (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
            <span className={status.connected && !status.requiresReconnect ? "text-emerald-700" : "text-amber-700"}>{status.requiresReconnect ? `Reconnect required${status.email ? ` for ${status.email}` : ""}` : status.connected ? `Connected${status.email ? ` as ${status.email}` : ""}` : "Not connected"}</span>
            <span className="text-foreground/55">{status.archivedCount} form packages backed up</span>
            {status.archivedPdfCount ? <span className="text-foreground/55">{status.archivedPdfCount} legacy PDFs backed up</span> : null}
            {status.lastArchivedAt ? <span className="text-foreground/55">Last backup {new Date(status.lastArchivedAt).toLocaleString()}</span> : null}
          </div>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            {status.connected ? <><button type="button" disabled={busy || !status.canManage} onClick={() => void disconnect()} className="h-9 rounded-md border border-foreground/20 px-3 text-xs font-medium disabled:opacity-50">Disconnect Drive</button>{status.requiresReconnect ? <button type="button" disabled={busy || !status.canManage} onClick={() => void connect()} className="h-9 rounded-md bg-[var(--hse-teal)] px-3 text-xs font-semibold text-white disabled:opacity-50">Reconnect Drive</button> : null}</> : <button type="button" disabled={busy || !status.canManage} onClick={() => void connect()} className="h-9 rounded-md bg-[var(--hse-teal)] px-3 text-xs font-semibold text-white disabled:opacity-50">Connect Google Drive</button>}
            {status.connected ? <button type="button" disabled={busy || !status.canManage} onClick={() => void archiveNow()} className="h-9 rounded-md border border-foreground/20 px-3 text-xs font-medium disabled:opacity-50">Back up waiting forms now</button> : null}
          </div>
          {status.lastError ? <p className="mt-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Last backup error: {status.lastError}. Form data stays in ISO Pro and retries until Drive confirms the backup.</p> : null}
        </>
      )}
      {message ? <p className="mt-3 text-xs text-foreground/70">{message}</p> : null}
      <p className="mt-3 text-[11px] text-foreground/50">Drive is connected to the workspace, so members signed in on another device use the same backup. New HTML form data syncs after submission; failed backups retry during daily maintenance. Google OAuth credentials and the token encryption key must be configured on the server.</p>
    </section>
  );
}
