"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { GoogleDriveMark } from "@/components/GoogleDriveMark";
import { useAuth } from "@/components/AuthProvider";
import { apiUrl } from "@/lib/client/apiBase";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";

type DriveStatus = { connected: boolean; requiresReconnect?: boolean; canManage: boolean; email: string | null; lastArchivedAt: string | null; lastError: string | null; archivedCount: number; archivedPdfCount?: number };

export function GoogleDriveArchiveSettings({ tenantSlug, promptOnOpen = false }: { tenantSlug: string; promptOnOpen?: boolean }) {
  const { session } = useAuth();
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [promptOpen, setPromptOpen] = useState(false);
  const archiveNowRef = useRef<() => void>(() => {});
  const token = session?.access_token || "";

  const load = useCallback(async () => {
    if (!token || !tenantSlug) return;
    const response = await fetch(apiUrl(`/api/archive/google/status?tenantSlug=${encodeURIComponent(tenantSlug)}`), { headers: { Authorization: `Bearer ${token}` } });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Could not load archive settings");
    setStatus(json as DriveStatus);
  }, [token, tenantSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load().catch((error: unknown) => setMessage(error instanceof Error ? error.message : "Could not load archive settings"));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("drive");
    if (!result) return;
    const timer = window.setTimeout(() => {
      setMessage(result === "connected" ? "Google Drive connected for this workspace. Submitted form data will back up there." : result === "denied" ? "Google Drive access was cancelled." : "Google Drive could not be connected. Check the server configuration and try again.");
      if (result === "connected") archiveNowRef.current();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!promptOnOpen || !status || !status.canManage || (status.connected && !status.requiresReconnect)) return;
    const promptKey = `iso-drive-backup-prompt:v1:${tenantSlug}`;
    let lastPrompt = 0;
    try { lastPrompt = Number(localStorage.getItem(promptKey) || 0); } catch { /* prompt can still show when storage is unavailable */ }
    if (Number.isFinite(lastPrompt) && Date.now() - lastPrompt < 24 * 60 * 60 * 1000) return;
    const timer = window.setTimeout(() => {
      setPromptOpen(true);
      try { localStorage.setItem(promptKey, String(Date.now())); } catch { /* ignore storage failures */ }
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [promptOnOpen, status, tenantSlug]);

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
        void load().then(() => { if (result === "connected") void archiveNow(); }).catch(() => {});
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
    setBusy(true);
    setStatus((current) => current ? { ...current, lastError: null } : current);
    setMessage("Backing up eligible submitted forms to Google Drive…");
    try {
      let formCount = 0;
      let uploadedPdfs = 0;
      let failedPdfs = 0;
      let pdfError = "";
      let moreWaiting = true;
      let attempts = 0;
      while (moreWaiting && attempts < 10) {
        const result = await request(`/api/archive/google/status?tenantSlug=${encodeURIComponent(tenantSlug)}`, { method: "POST" });
        formCount += Number(result.archived || 0);
        uploadedPdfs += Number(result.uploadedPdfs || 0);
        failedPdfs += Number(result.failedPdfs || 0);
        if (Array.isArray(result.pdfErrors) && result.pdfErrors[0]) pdfError = String(result.pdfErrors[0]);
        moreWaiting = Boolean(result.moreWaiting);
        attempts += 1;
      }
      const outcomes = [
        formCount ? `${formCount} form data backup${formCount === 1 ? "" : "s"}` : "",
        uploadedPdfs ? `${uploadedPdfs} submitted PDF${uploadedPdfs === 1 ? "" : "s"}` : "",
      ].filter(Boolean);
      setMessage([
        outcomes.length ? `Backed up ${outcomes.join(" and ")} to Google Drive.` : "No submitted forms were waiting for backup.",
        failedPdfs ? `${failedPdfs} PDF${failedPdfs === 1 ? " was" : "s were"} not uploaded and will retry. ${pdfError}` : "",
        moreWaiting ? "More forms remain queued and will continue on the next sync." : "",
      ].filter(Boolean).join(" "));
      await load();
      window.dispatchEvent(new Event("audits-cache-invalidated"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not archive forms");
      await load().catch(() => undefined);
    }
    finally { setBusy(false); }
  }

  archiveNowRef.current = () => { void archiveNow(); };

  return (
    <>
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
            {status.connected ? <button type="button" disabled={busy || !status.canManage} onClick={() => void archiveNow()} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-foreground/20 px-3 text-xs font-medium disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}{busy ? "Backing up…" : "Back up waiting forms now"}</button> : null}
          </div>
          {status.lastError ? <p className="mt-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900">Last backup error: {status.lastError}. Form data stays in ISO Pro and retries until Drive confirms the backup.</p> : null}
        </>
      )}
      {message ? <p className="mt-3 text-xs text-foreground/70">{message}</p> : null}
      <p className="mt-3 text-[11px] text-foreground/50">Drive is connected to the workspace, so members signed in on another device use the same backup. New HTML form data syncs after submission; failed backups retry during daily maintenance. Google OAuth credentials and the token encryption key must be configured on the server.</p>
    </section>
    {promptOpen ? (
      <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPromptOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="drive-backup-prompt-title" className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
          <div className="h-1.5 bg-[linear-gradient(90deg,#4285f4_0_25%,#34a853_25%_50%,#fbbc05_50%_75%,#ea4335_75%)]" />
          <div className="p-5 sm:p-6">
            <div className="flex items-start gap-3">
              <GoogleDriveMark className="mt-0.5 h-9 w-9 shrink-0" />
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Google Drive backup</p>
                <h2 id="drive-backup-prompt-title" className="mt-1 text-lg font-semibold text-slate-900">{status?.requiresReconnect ? "Reconnect Google Drive" : "Back up your submitted forms"}</h2>
              </div>
              <button type="button" aria-label="Close Google Drive reminder" onClick={() => setPromptOpen(false)} className="rounded-lg px-2 py-1 text-xl leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700">×</button>
            </div>
            <p className="mt-4 text-sm leading-6 text-slate-600">Connect this workspace to Google Drive to keep submitted form data backed up and make it available when you sign in on another device.</p>
            <p className="mt-2 text-xs text-slate-500">Your submitted forms remain in ISO Pro until Drive confirms each backup.</p>
            <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setPromptOpen(false)} className="h-10 rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50">Remind me later</button>
              <button type="button" disabled={busy} onClick={() => { setPromptOpen(false); void connect(); }} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#1a73e8] px-4 text-sm font-semibold text-white shadow-sm hover:bg-[#1765cc] disabled:opacity-60">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleDriveMark className="h-4 w-4" />}{busy ? "Connecting…" : status?.requiresReconnect ? "Reconnect Google Drive" : "Connect Google Drive"}</button>
            </div>
          </div>
        </section>
      </div>
    ) : null}
    </>
  );
}
