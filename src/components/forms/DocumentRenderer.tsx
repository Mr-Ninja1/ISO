"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Download, Loader2, RotateCcw, Send } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { NotificationModal } from "@/components/NotificationModal";
import { dbClearDraft, dbGetDocumentAsset, dbGetDraft, dbPutDocumentAsset, dbPutDraft } from "@/lib/client/formsDb";
import { apiUrl } from "@/lib/client/apiBase";
import { isAppOffline } from "@/lib/client/appOffline";
import { downloadSubmittedPdf, queueDocumentPdfSubmission } from "@/lib/client/documentPdfSubmissions";
import { upsertCachedAuditRow } from "@/lib/client/auditsListCache";
import { stampDocumentPdf } from "@/lib/documents/documentPdfExport";
import type { DocumentTemplateV1 } from "@/types/documentForms";

const DocumentPagePreview = dynamic(
  () => import("@/components/forms/DocumentPagePreview").then((module) => module.DocumentPagePreview),
  { loading: () => <div className="rounded-lg border border-foreground/15 bg-background p-5 text-sm text-foreground/70">Opening document…</div> }
);
const HtmlDocumentRunner = dynamic(
  () => import("@/components/forms/HtmlDocumentRunner").then((module) => module.HtmlDocumentRunner),
  { loading: () => <div className="rounded-lg border border-foreground/15 bg-background p-5 text-sm text-foreground/70">Opening form…</div> }
);

type Props = {
  tenantSlug: string;
  templateId: string;
  initialAuditId?: string;
  accessToken: string;
  schema: DocumentTemplateV1;
  templateUpdatedAt: string;
};

type TableValues = Record<string, Array<Record<string, unknown>>>;

function initialTableValues(schema: DocumentTemplateV1): TableValues {
  return Object.fromEntries(schema.tables.map((table) => [
    table.id,
    Array.from({ length: table.rows }, () => Object.fromEntries(table.columns.map((column) => [column.id, ""]))),
  ]));
}

export function DocumentRenderer(props: Props) {
  if (props.schema.mode === "rebuild") {
    if (props.schema.htmlForm) return <HtmlDocumentRunner {...props} />;
    return <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">This form layout is incomplete. Contact your workspace administrator.</div>;
  }
  return <OverlayDocumentRenderer {...props} />;
}

function OverlayDocumentRenderer({ tenantSlug, templateId, initialAuditId, accessToken, schema, templateUpdatedAt }: Props) {
  const { user } = useAuth();
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [tableValues, setTableValues] = useState<TableValues>(() => initialTableValues(schema));
  const [hydrated, setHydrated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [completedPdf, setCompletedPdf] = useState<Blob | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const submitGuardRef = useRef(false);
  const suppressNextDraftSaveRef = useRef(false);
  const [successMessage, setSuccessMessage] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const currentPage = schema.pages[pageIndex] || schema.pages[0];
  const fields = useMemo(() => schema.fields.filter((field) => field.page === currentPage?.page), [schema.fields, currentPage]);
  const tables = useMemo(() => schema.tables.filter((table) => table.page === currentPage?.page), [schema.tables, currentPage]);
  const hasCompactEntrySpaces = useMemo(() => {
    const entryTypes = new Set(["text", "textarea", "date", "time", "number", "temp", "yesno"]);
    const smallField = schema.fields.some((field) => entryTypes.has(field.type) && (field.box[2] - field.box[0] < 0.14 || field.box[3] - field.box[1] < 0.025));
    const smallTableCell = schema.tables.some((table) => {
      const rowHeight = (table.box[3] - table.box[1]) / Math.max(1, table.rows);
      return table.columns.some((column) => entryTypes.has(column.type) && (column.x[1] - column.x[0] < 0.14 || rowHeight < 0.025));
    });
    return smallField || smallTableCell;
  }, [schema.fields, schema.tables]);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError("");
      let hasCachedAsset = false;
      try {
        const [asset, draft] = await Promise.all([
          dbGetDocumentAsset(tenantSlug, templateId).catch(() => null),
          dbGetDraft(tenantSlug, templateId, initialAuditId).catch(() => null),
        ]);
        if (!active) return;
        if (draft?.payload && typeof draft.payload === "object") {
          const storedFields = draft.payload.__documentValues;
          const storedTables = draft.payload.__documentTables;
          if (storedFields && typeof storedFields === "object" && !Array.isArray(storedFields)) setValues(storedFields as Record<string, unknown>);
          if (storedTables && typeof storedTables === "object" && !Array.isArray(storedTables)) setTableValues({ ...initialTableValues(schema), ...(storedTables as TableValues) });
        }
        hasCachedAsset = Boolean(asset?.bytes);
        if (asset?.bytes) {
          setPdfBytes(new Uint8Array(asset.bytes));
          setLoading(false);
          setHydrated(true);
          // The saved PDF is immutable for a template version. Skip the URL and
          // download round trip on repeat opens, including Android WebView.
          if (asset.sourceUpdatedAt === templateUpdatedAt) return;
        }

        if (!accessToken || isAppOffline()) {
          if (!asset?.bytes) setError("This source PDF is not cached on this device. Open it once while online to use it offline.");
          return;
        }
        const signedUrlResponse = await fetch(`${apiUrl("/api/templates/document-source-url")}?tenantSlug=${encodeURIComponent(tenantSlug)}&templateId=${encodeURIComponent(templateId)}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        const signedUrlJson = await signedUrlResponse.json().catch(() => ({}));
        if (!signedUrlResponse.ok || typeof signedUrlJson.signedUrl !== "string") {
          if (!asset?.bytes) throw new Error(signedUrlJson.error || "Could not open the source PDF.");
          return;
        }
        const sourceResponse = await fetch(signedUrlJson.signedUrl);
        if (!sourceResponse.ok) throw new Error("Could not download the source PDF.");
        const bytes = new Uint8Array(await sourceResponse.arrayBuffer());
        if (!active) return;
        setPdfBytes(bytes);
        void dbPutDocumentAsset({
          tenantSlug,
          templateId,
          bytes: bytes.slice().buffer as ArrayBuffer,
          sourceUpdatedAt: templateUpdatedAt,
        }).catch(() => {});
      } catch (reason) {
        if (active && !hasCachedAsset) setError(reason instanceof Error ? reason.message : "Could not open this document.");
      } finally {
        if (active && !hasCachedAsset) {
          setLoading(false);
          setHydrated(true);
        }
      }
    }
    void load();
    return () => { active = false; };
  }, [tenantSlug, templateId, initialAuditId, accessToken, schema, templateUpdatedAt]);

  useEffect(() => {
    if (!hydrated) return;
    if (suppressNextDraftSaveRef.current) {
      suppressNextDraftSaveRef.current = false;
      return;
    }
    const timeout = window.setTimeout(() => {
      void dbPutDraft({
        tenantSlug,
        templateId,
        auditId: initialAuditId || null,
        payload: { __documentValues: values, __documentTables: tableValues },
      }).then(() => setStatus("Draft saved on this device."));
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [hydrated, tenantSlug, templateId, initialAuditId, values, tableValues]);

  const updateField = useCallback((fieldId: string, value: unknown) => {
    setValues((current) => ({ ...current, [fieldId]: value }));
    setStatus("");
    setCompletedPdf(null);
  }, []);

  const updateTableCell = useCallback((tableId: string, rowIndex: number, columnId: string, value: unknown) => {
    setTableValues((current) => {
      const rows = [...(current[tableId] || [])];
      rows[rowIndex] = { ...(rows[rowIndex] || {}), [columnId]: value };
      return { ...current, [tableId]: rows };
    });
    setStatus("");
    setCompletedPdf(null);
  }, []);

  async function clearForm() {
    suppressNextDraftSaveRef.current = true;
    setValues({});
    setTableValues(initialTableValues(schema));
    setCompletedPdf(null);
    setWarnings([]);
    setError("");
    setSuccessMessage("");
    setStatus("Form cleared. You can start a fresh entry.");
    setConfirmClear(false);
    await dbClearDraft(tenantSlug, templateId, initialAuditId).catch(() => {});
  }

  async function createPdf() {
    if (submitGuardRef.current) return;
    if (!pdfBytes) {
      setError("The source PDF is not ready yet.");
      return;
    }
    const missing = schema.fields.find((field) => field.required && (values[field.id] == null || values[field.id] === ""));
    if (missing) {
      setError(`${missing.label} is required.`);
      return;
    }
    submitGuardRef.current = true;
    setSubmitting(true);
    setError("");
    setStatus("");
    try {
      const result = await stampDocumentPdf(schema, pdfBytes, values, tableValues);
      const blob = new Blob([result.bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
      setCompletedPdf(blob);
      setWarnings(result.warnings);
      const fileName = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
      const submission = await queueDocumentPdfSubmission({
        tenantSlug,
        templateId,
        templateTitle: schema.title,
        filename: fileName,
        blob,
        accessToken,
      });
      const queuedAt = new Date().toISOString();
      upsertCachedAuditRow(user?.id || null, tenantSlug, {
        id: `pending:${submission.submissionId}`,
        status: "SUBMITTED",
        templateId,
        createdAt: queuedAt,
        updatedAt: queuedAt,
        submittedAt: queuedAt,
        template: { title: schema.title || "Form" },
        documentPdf: true,
        filename: fileName,
        devicePending: true,
      });
      await dbClearDraft(tenantSlug, templateId, initialAuditId);
      setSuccessMessage("Your completed PDF is saved on this device and is appearing in Submitted Forms while it syncs.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the completed PDF.");
    } finally {
      submitGuardRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 pb-24 sm:pb-6">
      {loading ? (
        <div className="flex items-center gap-2 rounded-lg border border-foreground/15 bg-background p-5 text-sm text-foreground/70"><Loader2 className="h-4 w-4 animate-spin" />Loading document…</div>
      ) : currentPage && pdfBytes ? (
        <DocumentPagePreview
          bytes={pdfBytes}
          page={currentPage}
          fields={fields}
          interactive
          values={values}
          tables={tables}
          tableValues={tableValues}
          onValueChange={updateField}
          onTableValueChange={updateTableCell}
          pageIndex={pageIndex}
          pageCount={schema.pages.length}
          onPageChange={setPageIndex}
          toolbarAction={<div className="flex items-center gap-2">
            <button type="button" disabled={loading || submitting || !hydrated} onClick={() => setConfirmClear(true)} className="inline-flex h-8 items-center gap-1 rounded border border-foreground/20 px-2 text-xs font-medium disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" />Clear</button>
            <button type="button" disabled={loading || submitting || !pdfBytes} onClick={() => void createPdf()} className="inline-flex h-8 items-center gap-1.5 rounded bg-foreground px-3 text-xs font-semibold text-background shadow-sm disabled:opacity-50">
              {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {submitting ? "Submitting…" : "Submit form"}
            </button>
          </div>}
        />
      ) : null}
      {status && <p aria-live="polite" className="text-xs text-foreground/60">{status}</p>}
      {hasCompactEntrySpaces && <p className="text-xs text-foreground/60">Some fields or table cells are small. Keep entries brief; longer text may not fit in the final PDF.</p>}
      {schema.tables.length > 0 && <p className="text-xs text-foreground/60">PDF tables keep their printed row count. This form does not add rows beyond the uploaded page.</p>}
      {warnings.length > 0 && <div className="rounded-lg border border-amber-400/60 bg-amber-50 p-3 text-sm text-amber-900"><p className="font-medium">Some text did not fit its printed space:</p><ul className="list-disc pl-5">{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
      {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
      {completedPdf && <button type="button" onClick={() => void downloadSubmittedPdf(completedPdf, `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`)} className="inline-flex h-10 items-center justify-center gap-2 self-start rounded-md border border-foreground/20 px-4 text-sm"><Download className="h-4 w-4" />Download PDF again</button>}
      <NotificationModal open={confirmClear} title="Clear this form?" message="This clears the answers entered on this device. Submitted PDFs are not affected." tone="warning" actionLabel="Clear form" cancelLabel="Keep answers" actionTone="danger" onClose={() => setConfirmClear(false)} onCancel={() => setConfirmClear(false)} onAction={() => void clearForm()} />
      <NotificationModal open={Boolean(successMessage)} title="Form submitted" message={successMessage} tone="success" actionLabel="Done" onClose={() => setSuccessMessage("")} />
    </div>
  );
}
