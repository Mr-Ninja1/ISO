"use client";

import type { AuditReportData } from "@/types/auditReport";
import { readAuditsListCache } from "@/lib/client/auditsListCache";
import { getOfflineSubmittedForms } from "@/lib/client/auditSyncQueue";
import { readAuditTemplateCache } from "@/lib/client/auditTemplateCache";
import { dbGetTemplate, dbGetPdfSubmission, dbListOutbox } from "@/lib/client/formsDb";
import type { FormSchemaV1 } from "@/types/forms";
import type { HtmlDocumentTemplateV1 } from "@/types/htmlDocument";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isServerAuditId(auditId: string) {
  return UUID_RE.test(auditId);
}

/** Parse cached full-page snapshot written when a report was viewed or submitted. */
export function parseReportSnapshotFromLocalStorage(tenantSlug: string, auditId: string): AuditReportData | null {
  if (typeof window === "undefined" || !tenantSlug || !auditId) return null;
  try {
    const raw = localStorage.getItem(`audit-report-snapshot:v1:${tenantSlug}:${auditId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      title?: string;
      status?: string;
      createdAt?: string;
      tenantName?: string;
      templateId?: string | null;
      payload?: Record<string, unknown>;
      schema?: FormSchemaV1 | HtmlDocumentTemplateV1 | null;
    };
    if (!parsed?.payload || typeof parsed.payload !== "object" || Array.isArray(parsed.payload)) return null;
    const schema =
      parsed.schema && typeof parsed.schema === "object" && !Array.isArray(parsed.schema)
        ? (parsed.schema as FormSchemaV1 | HtmlDocumentTemplateV1)
        : null;
    return {
      id: auditId,
      status: parsed.status || "SUBMITTED",
      createdAt: parsed.createdAt || new Date().toISOString(),
      payload: parsed.payload as Record<string, unknown>,
      tenant: { name: parsed.tenantName || tenantSlug, slug: tenantSlug, logoUrl: null },
      template: { title: parsed.title || "Form", schema },
      templateId: typeof parsed.templateId === "string" ? parsed.templateId : undefined,
    };
  } catch {
    return null;
  }
}

export function buildReportFromListCache(
  userId: string | null,
  tenantSlug: string,
  auditId: string
): AuditReportData | null {
  const cache = readAuditsListCache(userId, tenantSlug);
  const row = cache?.rows.find((entry) => entry.id === auditId);
  if (!row) return null;

  return {
    id: auditId,
    status: row.status,
    createdAt: row.createdAt,
    payload: {},
    tenant: { name: tenantSlug, slug: tenantSlug, logoUrl: null },
    template: { title: row.template.title || "Form", schema: null },
    templateId: row.templateId,
    documentPdf: row.documentPdf,
    documentFilename: row.filename,
    archivePending: row.archivePending,
  };
}

/** Queued / offline-only submission payloads keyed by server audit id or draft id. */
export async function buildReportFromDeviceStores(tenantSlug: string, auditId: string): Promise<AuditReportData | null> {
  if (!tenantSlug || !auditId) return null;

  const pdfId = auditId.startsWith("pending:") ? auditId.slice("pending:".length) : auditId;
  try {
    const pdf = await dbGetPdfSubmission(pdfId);
    if (pdf && pdf.tenantSlug === tenantSlug) {
      const template = await dbGetTemplate(tenantSlug, pdf.templateId);
      return {
        id: auditId,
        status: "SUBMITTED",
        createdAt: new Date(pdf.createdAt).toISOString(),
        payload: {},
        tenant: { name: template?.tenantName || tenantSlug, slug: tenantSlug, logoUrl: template?.tenantLogoUrl ?? null },
        template: { title: pdf.templateTitle || template?.title || "Form", schema: template?.schema && (!("format" in template.schema) || template.schema.format === "html-document-v1") ? template.schema as FormSchemaV1 | HtmlDocumentTemplateV1 : null },
        templateId: pdf.templateId,
        documentPdf: true,
        documentFilename: pdf.filename,
        archivePending: pdf.pendingSync,
      };
    }
  } catch {
    // Continue to older offline submission stores.
  }
  if (isServerAuditId(auditId)) return null;

  try {
    const outbox = await dbListOutbox(tenantSlug);
    for (const item of outbox) {
      if (item.mode !== "submit") continue;
      const pendingId = `pending:${item.id}`;
      const matches = auditId === pendingId || (item.auditId && item.auditId === auditId);
      if (!matches) continue;

      const tpl = await dbGetTemplate(tenantSlug, item.templateId);
      const reportId = auditId === pendingId ? pendingId : auditId;
      return {
        id: reportId,
        status: "SUBMITTED",
        createdAt: new Date(item.createdAt).toISOString(),
        payload: item.payload && typeof item.payload === "object" && !Array.isArray(item.payload) ? item.payload : {},
        tenant: { name: tpl?.tenantName || tenantSlug, slug: tenantSlug, logoUrl: tpl?.tenantLogoUrl ?? null },
        template: { title: tpl?.title || "Form", schema: tpl?.schema && (!("format" in tpl.schema) || tpl.schema.format === "html-document-v1") ? tpl.schema as FormSchemaV1 | HtmlDocumentTemplateV1 : null },
        templateId: item.templateId,
      };
    }
  } catch {
    // ignore
  }

  try {
    for (const form of getOfflineSubmittedForms(tenantSlug)) {
      const matchQueue = auditId === `pending:${form.queueId}`;
      if (!matchQueue) continue;
      const tpl = await dbGetTemplate(tenantSlug, form.templateId);
      return {
        id: auditId,
        status: "SUBMITTED",
        createdAt: new Date(form.createdAt).toISOString(),
        payload:
          form.payload && typeof form.payload === "object" && !Array.isArray(form.payload) ? form.payload : {},
        tenant: { name: tpl?.tenantName || tenantSlug, slug: tenantSlug, logoUrl: tpl?.tenantLogoUrl ?? null },
        template: { title: form.templateTitle || tpl?.title || "Form", schema: tpl?.schema && (!("format" in tpl.schema) || tpl.schema.format === "html-document-v1") ? tpl.schema as FormSchemaV1 | HtmlDocumentTemplateV1 : null },
        templateId: form.templateId,
      };
    }
  } catch {
    // ignore
  }

  return null;
}

export async function enrichReportWithCachedTemplateSchema(
  tenantSlug: string,
  templateId: string | undefined,
  audit: AuditReportData
): Promise<AuditReportData> {
  if (!templateId || audit.template?.schema) return audit;

  const cached = readAuditTemplateCache(tenantSlug, templateId);
  if (cached?.template?.schema) {
    return {
      ...audit,
      template: {
        title: audit.template.title || cached.template.title,
        schema: cached.template.schema as FormSchemaV1 | HtmlDocumentTemplateV1,
      },
    };
  }

  try {
    const tpl = await dbGetTemplate(tenantSlug, templateId);
    if (!tpl?.schema) return audit;
    return {
      ...audit,
      template: {
        title: audit.template.title || tpl.title,
        schema: tpl.schema as FormSchemaV1 | HtmlDocumentTemplateV1,
      },
    };
  } catch {
    return audit;
  }
}
