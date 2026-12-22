"use client";

import Dexie, { type Table } from "dexie";
import type { FormSchemaV1 } from "@/types/forms";
import type { DocumentTemplateV1 } from "@/types/documentForms";
import type { HtmlDocumentTemplateV1 } from "@/types/htmlDocument";
import { readClientSubmissionId } from "@/lib/submissionMeta";

export type DbTemplateRow = {
  tenantSlug: string;
  templateId: string;
  updatedAt: string;
  title: string;
  schema: FormSchemaV1 | DocumentTemplateV1 | HtmlDocumentTemplateV1;
  tenantName: string;
  tenantLogoUrl: string | null;
  cachedAt: number;
};

export type DbDocumentAssetRow = {
  key: string;
  tenantSlug: string;
  templateId: string;
  bytes: ArrayBuffer;
  /** Template version whose source PDF is stored here. Missing on older cache rows. */
  sourceUpdatedAt?: string;
  updatedAtLocal: number;
};

export type DbDraftRow = {
  tenantSlug: string;
  templateId: string;
  /** Server audit id if known (draft row id). */
  auditId: string | null;
  payload: Record<string, unknown>;
  updatedAtLocal: number;
};

export type DbOutboxRow = {
  id: string;
  tenantSlug: string;
  templateId: string;
  mode: "draft" | "submit";
  auditId?: string | null;
  payload: Record<string, unknown>;
  /** Indexed for idempotent enqueue / retry. */
  clientSubmissionId?: string | null;
  createdAt: number;
  tries: number;
  lastError?: string | null;
};

export type DbPdfSubmissionRow = {
  id: string;
  tenantSlug: string;
  templateId: string;
  templateTitle: string;
  filename: string;
  pdfBytes: ArrayBuffer;
  createdAt: number;
  pendingSync: boolean;
  lastError?: string | null;
};

class IsoFormsDb extends Dexie {
  templates!: Table<DbTemplateRow, string>;
  documents!: Table<DbDocumentAssetRow, string>;
  drafts!: Table<DbDraftRow, string>;
  outbox!: Table<DbOutboxRow, string>;
  pdfSubmissions!: Table<DbPdfSubmissionRow, string>;

  constructor() {
    super("iso_forms_v1");
    this.version(1).stores({
      templates: "&key, tenantSlug, templateId, updatedAt, cachedAt",
      drafts: "&key, tenantSlug, templateId, updatedAtLocal",
      outbox: "&id, tenantSlug, templateId, createdAt",
    });
    this.version(2).stores({
      templates: "&key, tenantSlug, templateId, updatedAt, cachedAt",
      drafts: "&key, tenantSlug, templateId, updatedAtLocal",
      outbox: "&id, tenantSlug, templateId, createdAt, clientSubmissionId",
    }).upgrade(async (tx) => {
      const rows = await tx.table("outbox").toArray();
      for (const row of rows) {
        const submissionId = readClientSubmissionId((row as DbOutboxRow).payload);
        if (submissionId) {
          await tx.table("outbox").update((row as DbOutboxRow).id, { clientSubmissionId: submissionId });
        }
      }
    });
    this.version(3).stores({
      templates: "&key, tenantSlug, templateId, updatedAt, cachedAt",
      drafts: "&key, tenantSlug, templateId, updatedAtLocal",
      outbox: "&id, tenantSlug, templateId, createdAt, clientSubmissionId",
      documents: "&key, tenantSlug, templateId, updatedAtLocal",
    });
    this.version(4).stores({
      templates: "&key, tenantSlug, templateId, updatedAt, cachedAt",
      drafts: "&key, tenantSlug, templateId, updatedAtLocal",
      outbox: "&id, tenantSlug, templateId, createdAt, clientSubmissionId",
      documents: "&key, tenantSlug, templateId, updatedAtLocal",
      pdfSubmissions: "&id, tenantSlug, templateId, createdAt",
    });

    this.templates.mapToClass(class {});
    this.drafts.mapToClass(class {});
    this.outbox.mapToClass(class {});
  }
}

let dbSingleton: IsoFormsDb | null = null;
const draftOperations = new Map<string, Promise<unknown>>();

function serializeDraftOperation<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = draftOperations.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  draftOperations.set(key, next);
  void next.finally(() => {
    if (draftOperations.get(key) === next) draftOperations.delete(key);
  }).catch(() => {});
  return next;
}

function getDb(): IsoFormsDb | null {
  if (typeof window === "undefined") return null;
  if (dbSingleton) return dbSingleton;
  dbSingleton = new IsoFormsDb();
  return dbSingleton;
}

function templateKey(tenantSlug: string, templateId: string) {
  return `${tenantSlug}:${templateId}`;
}

function draftKey(tenantSlug: string, templateId: string, auditId?: string | null) {
  return auditId ? `${tenantSlug}:${templateId}:${auditId}` : `${tenantSlug}:${templateId}`;
}

export async function dbGetTemplate(tenantSlug: string, templateId: string): Promise<DbTemplateRow | null> {
  const db = getDb();
  if (!db) return null;
  return (await db.templates.get(templateKey(tenantSlug, templateId))) ?? null;
}

export async function dbPutTemplate(row: Omit<DbTemplateRow, "cachedAt">): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.templates.put({ ...row, cachedAt: Date.now(), key: templateKey(row.tenantSlug, row.templateId) } as any);
}

function documentAssetKey(tenantSlug: string, templateId: string) {
  return `${tenantSlug}:${templateId}`;
}

export async function dbGetDocumentAsset(tenantSlug: string, templateId: string): Promise<DbDocumentAssetRow | null> {
  const db = getDb();
  if (!db) return null;
  return (await db.documents.get(documentAssetKey(tenantSlug, templateId))) ?? null;
}

export async function dbPutDocumentAsset(row: Omit<DbDocumentAssetRow, "key" | "updatedAtLocal">): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.documents.put({ ...row, key: documentAssetKey(row.tenantSlug, row.templateId), updatedAtLocal: Date.now() });
}

export async function dbGetDraft(
  tenantSlug: string,
  templateId: string,
  auditId?: string | null,
): Promise<DbDraftRow | null> {
  const db = getDb();
  if (!db) return null;
  if (auditId) {
    const scoped = await db.drafts.get(draftKey(tenantSlug, templateId, auditId));
    if (scoped) return scoped;
    // Read legacy rows only when they belong to the requested audit.
    const legacy = await db.drafts.get(draftKey(tenantSlug, templateId));
    return legacy && (legacy.auditId === auditId || legacy.auditId == null) ? legacy : null;
  }

  const rows = await db.drafts.where("templateId").equals(templateId).toArray();
  const scopedRows = rows
    .filter((row) => row.tenantSlug === tenantSlug)
    .sort((a, b) => b.updatedAtLocal - a.updatedAtLocal);
  return scopedRows[0] ?? null;
}

export async function dbPutDraft(row: Omit<DbDraftRow, "updatedAtLocal"> & { updatedAtLocal?: number }): Promise<void> {
  const db = getDb();
  if (!db) return;
  const key = draftKey(row.tenantSlug, row.templateId, row.auditId);
  await serializeDraftOperation(key, () => db.drafts.put({
    ...row,
    updatedAtLocal: typeof row.updatedAtLocal === "number" ? row.updatedAtLocal : Date.now(),
    key,
  } as any));
}

export async function dbClearDraft(tenantSlug: string, templateId: string, auditId?: string | null): Promise<void> {
  const db = getDb();
  if (!db) return;
  const key = draftKey(tenantSlug, templateId, auditId);
  await serializeDraftOperation(key, async () => {
    await db.drafts.delete(key);
    if (!auditId) return;
    const legacyKey = draftKey(tenantSlug, templateId);
    const legacy = await db.drafts.get(legacyKey);
    if (legacy && (legacy.auditId === auditId || legacy.auditId == null)) await db.drafts.delete(legacyKey);
  });
}

export async function dbListDraftsForTenant(tenantSlug: string): Promise<DbDraftRow[]> {
  const db = getDb();
  if (!db) return [];
  return await db.drafts.where("tenantSlug").equals(tenantSlug).toArray();
}

export async function dbFindOutboxByClientSubmissionId(
  clientSubmissionId: string
): Promise<DbOutboxRow | null> {
  const db = getDb();
  if (!db || !clientSubmissionId.trim()) return null;
  const byIndex = await db.outbox.where("clientSubmissionId").equals(clientSubmissionId).first();
  if (byIndex) return byIndex;
  // Fallback for rows written before the indexed field existed.
  const all = await db.outbox.toArray();
  return all.find((row) => readClientSubmissionId(row.payload) === clientSubmissionId) ?? null;
}

/**
 * Enqueue (or replace) an outbox row. Same clientSubmissionId never stacks duplicates.
 */
export async function dbEnqueueOutbox(
  row: Omit<DbOutboxRow, "id" | "createdAt" | "tries" | "clientSubmissionId">
): Promise<DbOutboxRow | null> {
  const db = getDb();
  if (!db) return null;

  const clientSubmissionId = readClientSubmissionId(row.payload);
  return db.transaction("rw", db.outbox, async () => {
    if (clientSubmissionId) {
      const indexedMatches = await db.outbox
        .where("clientSubmissionId")
        .equals(clientSubmissionId)
        .toArray();
      const payloadMatches = (await db.outbox.toArray()).filter(
        (candidate) =>
          readClientSubmissionId(candidate.payload) === clientSubmissionId &&
          !indexedMatches.some((indexed) => indexed.id === candidate.id)
      );
      const matches = [...indexedMatches, ...payloadMatches].sort(
        (a, b) => a.createdAt - b.createdAt
      );
      const existing = matches[0];

      if (existing) {
        for (const duplicate of matches.slice(1)) {
          await db.outbox.delete(duplicate.id);
        }
        const updated: DbOutboxRow = {
          ...existing,
          tenantSlug: row.tenantSlug,
          templateId: row.templateId,
          mode: row.mode,
          auditId: row.auditId,
          payload: row.payload,
          clientSubmissionId,
          lastError: null,
        };
        await db.outbox.put(updated);
        return updated;
      }
    }

    const item: DbOutboxRow = {
      id: `ob_${Math.random().toString(16).slice(2)}_${Date.now()}`,
      createdAt: Date.now(),
      tries: 0,
      lastError: null,
      clientSubmissionId: clientSubmissionId || null,
      ...row,
    };
    await db.outbox.put(item);
    return item;
  });
}

export async function dbListOutbox(tenantSlug: string): Promise<DbOutboxRow[]> {
  const db = getDb();
  if (!db) return [];
  return await db.outbox.where("tenantSlug").equals(tenantSlug).sortBy("createdAt");
}

export async function dbListOutboxAll(): Promise<DbOutboxRow[]> {
  const db = getDb();
  if (!db) return [];
  return await db.outbox.orderBy("createdAt").toArray();
}

export async function dbCountOutbox(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  return await db.outbox.count();
}

export async function dbMarkOutboxFailed(id: string, message: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  const existing = await db.outbox.get(id);
  if (!existing) return;
  await db.outbox.put({
    ...existing,
    tries: (existing.tries || 0) + 1,
    lastError: message || "sync failed",
  });
}

export async function dbDeleteOutbox(id: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.outbox.delete(id);
}

export async function dbPutPdfSubmission(row: DbPdfSubmissionRow): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.pdfSubmissions.put(row);
}

export async function dbGetPdfSubmission(id: string): Promise<DbPdfSubmissionRow | null> {
  const db = getDb();
  if (!db) return null;
  return (await db.pdfSubmissions.get(id)) ?? null;
}

export async function dbListPdfSubmissions(tenantSlug: string): Promise<DbPdfSubmissionRow[]> {
  const db = getDb();
  if (!db) return [];
  return db.pdfSubmissions.where("tenantSlug").equals(tenantSlug).sortBy("createdAt");
}

export async function dbListPendingPdfSubmissions(): Promise<DbPdfSubmissionRow[]> {
  const db = getDb();
  if (!db) return [];
  return (await db.pdfSubmissions.toArray()).filter((row) => row.pendingSync).sort((a, b) => a.createdAt - b.createdAt);
}

export async function dbCountPendingPdfSubmissions(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  return (await db.pdfSubmissions.toArray()).filter((row) => row.pendingSync).length;
}

export async function dbDeletePdfSubmission(id: string): Promise<void> {
  const db = getDb();
  if (!db) return;
  await db.pdfSubmissions.delete(id);
}

