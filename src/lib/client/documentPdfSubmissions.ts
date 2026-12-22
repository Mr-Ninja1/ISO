"use client";

import {
  dbCountPendingPdfSubmissions,
  dbDeletePdfSubmission,
  dbGetPdfSubmission,
  dbListPendingPdfSubmissions,
  dbPutPdfSubmission,
  type DbPdfSubmissionRow,
} from "@/lib/client/formsDb";
import { apiUrl } from "@/lib/client/apiBase";
import { isAppOffline } from "@/lib/client/appOffline";
import { AUDIT_OUTBOX_CHANGED_EVENT } from "@/lib/client/auditSyncQueue";

const pdfPostInFlight = new Map<string, Promise<string>>();

function newSubmissionId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (token) => {
      const random = Math.floor(Math.random() * 16);
      return (token === "x" ? random : (random & 0x3) | 0x8).toString(16);
    });
}

function notifyPdfQueueChanged(tenantSlug: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(AUDIT_OUTBOX_CHANGED_EVENT));
  window.dispatchEvent(new CustomEvent("audits-cache-invalidated", { detail: { tenantSlug } }));
}

async function postPdf(row: DbPdfSubmissionRow, accessToken: string) {
  const form = new FormData();
  form.set("tenantSlug", row.tenantSlug);
  form.set("templateId", row.templateId);
  form.set("filename", row.filename);
  form.set("submissionId", row.id);
  form.set("file", new Blob([row.pdfBytes], { type: "application/pdf" }), row.filename);
  const response = await fetch(apiUrl("/api/templates/document-submit"), {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
  });
  const result = await response.json().catch(() => ({})) as { error?: string; submissionId?: string };
  if (!response.ok) throw new Error(result.error || "Could not submit the completed PDF.");
  return result.submissionId || row.id;
}

function postPdfOnce(row: DbPdfSubmissionRow, accessToken: string) {
  const current = pdfPostInFlight.get(row.id);
  if (current) return current;
  const request = postPdf(row, accessToken).finally(() => {
    if (pdfPostInFlight.get(row.id) === request) pdfPostInFlight.delete(row.id);
  });
  pdfPostInFlight.set(row.id, request);
  return request;
}

async function markPdfSynced(row: DbPdfSubmissionRow, serverId: string) {
  const synced = { ...row, id: serverId, pendingSync: false, lastError: null };
  if (serverId !== row.id) await dbDeletePdfSubmission(row.id);
  await dbPutPdfSubmission(synced);
  notifyPdfQueueChanged(row.tenantSlug);
  return synced;
}

export async function saveAndSubmitDocumentPdf(input: {
  tenantSlug: string;
  templateId: string;
  templateTitle: string;
  filename: string;
  blob: Blob;
  accessToken: string;
}) {
  const row: DbPdfSubmissionRow = {
    id: newSubmissionId(),
    tenantSlug: input.tenantSlug,
    templateId: input.templateId,
    templateTitle: input.templateTitle,
    filename: input.filename,
    pdfBytes: await input.blob.arrayBuffer(),
    createdAt: Date.now(),
    pendingSync: true,
  };
  await dbPutPdfSubmission(row);
  notifyPdfQueueChanged(input.tenantSlug);

  if (!input.accessToken || isAppOffline()) return { submissionId: row.id, synced: false };
  try {
    const serverId = await postPdfOnce(row, input.accessToken);
    const syncedRow = await markPdfSynced(row, serverId);
    return { submissionId: syncedRow.id, synced: true };
  } catch (error) {
    await dbPutPdfSubmission({ ...row, lastError: error instanceof Error ? error.message : "Sync will retry." });
    notifyPdfQueueChanged(input.tenantSlug);
    // The generated PDF is safely stored on this device and will retry later.
    return { submissionId: row.id, synced: false };
  }
}

/** Persist a completed PDF first and let the authenticated upload run in the background. */
export async function queueDocumentPdfSubmission(input: {
  tenantSlug: string;
  templateId: string;
  templateTitle: string;
  filename: string;
  blob: Blob;
  accessToken: string;
}) {
  const row: DbPdfSubmissionRow = {
    id: newSubmissionId(),
    tenantSlug: input.tenantSlug,
    templateId: input.templateId,
    templateTitle: input.templateTitle,
    filename: input.filename,
    pdfBytes: await input.blob.arrayBuffer(),
    createdAt: Date.now(),
    pendingSync: true,
  };
  await dbPutPdfSubmission(row);
  notifyPdfQueueChanged(input.tenantSlug);

  if (input.accessToken && !isAppOffline()) {
    void postPdfOnce(row, input.accessToken)
      .then((serverId) => markPdfSynced(row, serverId))
      .catch(async (error) => {
        await dbPutPdfSubmission({ ...row, lastError: error instanceof Error ? error.message : "Sync will retry." });
        notifyPdfQueueChanged(input.tenantSlug);
      });
  }
  return { submissionId: row.id, synced: false };
}

export async function syncPendingDocumentPdfs(accessToken: string) {
  if (!accessToken || isAppOffline()) return { processed: 0, remaining: await dbCountPendingPdfSubmissions() };
  let processed = 0;
  for (const row of await dbListPendingPdfSubmissions()) {
    try {
      const serverId = await postPdfOnce(row, accessToken);
      await markPdfSynced(row, serverId);
      processed += 1;
    } catch (error) {
      await dbPutPdfSubmission({ ...row, lastError: error instanceof Error ? error.message : "Sync will retry." });
    }
  }
  return { processed, remaining: await dbCountPendingPdfSubmissions() };
}

export async function getLocalSubmittedPdfUrl(submissionId: string) {
  const row = await dbGetPdfSubmission(submissionId);
  if (!row) return null;
  return URL.createObjectURL(new Blob([row.pdfBytes], { type: "application/pdf" }));
}

export async function downloadSubmittedPdf(blob: Blob, filename: string) {
  const safeName = filename.replace(/[\\/<>:\"|?*\r\n]+/g, "_").trim() || "submitted-form.pdf";
  const { isCapacitorNativeApp } = await import("@/lib/capacitor/runtime");
  if (isCapacitorNativeApp()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([
      import("@capacitor/filesystem"),
      import("@capacitor/share"),
    ]);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const saved = await Filesystem.writeFile({
      path: `ISO Pro/${safeName}`,
      data: btoa(binary),
      directory: Directory.Documents,
      recursive: true,
    });
    await Share.share({ title: safeName, url: saved.uri, dialogTitle: "Save or share PDF" });
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
