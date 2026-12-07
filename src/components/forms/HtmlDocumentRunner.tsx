"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Loader2, RotateCcw, Send } from "lucide-react";
import { NotificationModal } from "@/components/NotificationModal";
import { HtmlFormView, type HtmlTableValues } from "@/components/forms/HtmlFormView";
import { dbClearDraft, dbGetDraft, dbPutDraft } from "@/lib/client/formsDb";
import { downloadSubmittedPdf, saveAndSubmitDocumentPdf } from "@/lib/client/documentPdfSubmissions";
import { generateHtmlFormVectorPdf } from "@/lib/htmlFormPdfExport";
import { collectHtmlFormFields } from "@/lib/documents/htmlFormSchema";
import type { DocumentTemplateV1 } from "@/types/documentForms";
import type { HtmlFormDocument } from "@/types/htmlForm";

function initialTableValues(layout: HtmlFormDocument): HtmlTableValues {
  const tables: HtmlTableValues = {};
  for (const page of layout.pages) for (const section of page.sections) for (const block of section.blocks) {
    if (block.type === "table") tables[block.key] = Array.from({ length: block.initialRows }, () => Object.fromEntries(block.columns.map((column) => [column.key, ""])));
  }
  return tables;
}

function isMissingRequiredValue(field: ReturnType<typeof collectHtmlFormFields>[number], value: unknown) {
  if (value == null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (field.type === "choice" && typeof value === "object") return Object.keys(value).length === 0;
  return false;
}

export function HtmlDocumentRunner({
  tenantSlug,
  templateId,
  initialAuditId,
  accessToken,
  schema,
}: {
  tenantSlug: string;
  templateId: string;
  initialAuditId?: string;
  accessToken: string;
  schema: DocumentTemplateV1;
}) {
  const layout = schema.htmlForm;
  const formRef = useRef<HTMLDivElement>(null);
  const submitGuardRef = useRef(false);
  const suppressNextDraftSaveRef = useRef(false);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [tableValues, setTableValues] = useState<HtmlTableValues>(() => layout ? initialTableValues(layout) : {});
  const [hydrated, setHydrated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [completedPdf, setCompletedPdf] = useState<Blob | null>(null);
  const [successMessage, setSuccessMessage] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    let active = true;
    void dbGetDraft(tenantSlug, templateId, initialAuditId).then((draft) => {
      if (!active) return;
      const payload = draft?.payload;
      if (payload && typeof payload === "object") {
        const savedValues = payload.__htmlFormValues;
        const savedTables = payload.__htmlFormTables;
        if (savedValues && typeof savedValues === "object" && !Array.isArray(savedValues)) setValues(savedValues as Record<string, unknown>);
        if (savedTables && typeof savedTables === "object" && !Array.isArray(savedTables) && layout) setTableValues({ ...initialTableValues(layout), ...(savedTables as HtmlTableValues) });
      }
      setHydrated(true);
    }).catch(() => { if (active) setHydrated(true); });
    return () => { active = false; };
  }, [tenantSlug, templateId, initialAuditId, layout]);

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
        payload: { __htmlFormValues: values, __htmlFormTables: tableValues },
      }).then(() => setStatus("Draft saved on this device."));
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [hydrated, tenantSlug, templateId, initialAuditId, values, tableValues]);

  const onValueChange = useCallback((key: string, value: unknown) => {
    setValues((current) => ({ ...current, [key]: value }));
    setStatus("");
    setCompletedPdf(null);
  }, []);

  const onTableValueChange = useCallback((tableKey: string, row: number, columnKey: string, value: unknown) => {
    setTableValues((current) => {
      const rows = [...(current[tableKey] || [])];
      rows[row] = { ...(rows[row] || {}), [columnKey]: value };
      return { ...current, [tableKey]: rows };
    });
    setStatus("");
    setCompletedPdf(null);
  }, []);

  const onAddRow = useCallback((tableKey: string) => {
    const table = layout?.pages.flatMap((page) => page.sections.flatMap((section) => section.blocks)).find((block) => block.type === "table" && block.key === tableKey);
    if (!table || table.type !== "table") return;
    setTableValues((current) => ({
      ...current,
      [tableKey]: [...(current[tableKey] || []), Object.fromEntries(table.columns.map((column) => [column.key, ""]))],
    }));
  }, [layout]);

  async function clearForm() {
    suppressNextDraftSaveRef.current = true;
    setValues({});
    if (layout) setTableValues(initialTableValues(layout));
    setCompletedPdf(null);
    setError("");
    setSuccessMessage("");
    setStatus("Form cleared. You can start a fresh entry.");
    setConfirmClear(false);
    await dbClearDraft(tenantSlug, templateId, initialAuditId).catch(() => {});
  }

  async function submit() {
    if (submitGuardRef.current) return;
    if (!layout || !formRef.current) return;
    const missing = collectHtmlFormFields(layout).find((field) => {
      const value = values[field.key];
      return Boolean(field.required && isMissingRequiredValue(field, value));
    });
    if (missing) {
      setError(`${missing.label} is required.`);
      return;
    }
    submitGuardRef.current = true;
    setSubmitting(true);
    setError("");
    setStatus("");
    formRef.current.classList.add("pdf-exporting");
    try {
      const blob = await generateHtmlFormVectorPdf(layout, values, tableValues, schema.title);
      setCompletedPdf(blob);
      const filename = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
      const submission = await saveAndSubmitDocumentPdf({
        tenantSlug,
        templateId,
        templateTitle: schema.title,
        filename,
        blob,
        accessToken,
      });
      await dbClearDraft(tenantSlug, templateId, initialAuditId);
      setSuccessMessage(submission.synced
        ? "Your completed PDF is saved in Submitted Forms."
        : "Your form is saved on this device and will appear in Submitted Forms when it syncs after reconnecting.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the completed PDF.");
    } finally {
      formRef.current?.classList.remove("pdf-exporting");
      submitGuardRef.current = false;
      setSubmitting(false);
    }
  }

  if (!layout) return <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">This rebuilt form is missing its layout description.</div>;
  const completedFilename = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
  return <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 pb-24 sm:pb-6">
    <div className="sticky top-0 z-20 flex items-center justify-between rounded-lg border border-foreground/15 bg-background/95 px-3 py-2 shadow-sm backdrop-blur">
      <div><h1 className="text-sm font-semibold">{schema.title}</h1><p className="text-xs text-foreground/60">{process.env.NODE_ENV !== "production" ? "Local vector test · upload paused" : "Draft saves on this device"}</p></div>
      <div className="flex items-center gap-2">
      <button type="button" disabled={submitting || !hydrated} onClick={() => setConfirmClear(true)} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/70 disabled:opacity-50">
        <RotateCcw className="h-3.5 w-3.5" />Clear form
      </button>
      <button type="button" disabled={submitting || !hydrated} onClick={() => void submit()} className="inline-flex h-9 items-center gap-2 rounded bg-foreground px-3 text-xs font-semibold text-background disabled:opacity-50">
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{submitting ? "Submitting…" : "Submit form"}
      </button>
      </div>
    </div>
    <HtmlFormView ref={formRef} documentLayout={layout} interactive values={values} tableValues={tableValues} onValueChange={onValueChange} onTableValueChange={onTableValueChange} onAddRow={onAddRow} />
    {status && <p aria-live="polite" className="text-xs text-foreground/60">{status}</p>}
    {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    {completedPdf && <button type="button" onClick={() => void downloadSubmittedPdf(completedPdf, completedFilename)} className="inline-flex h-10 items-center justify-center gap-2 self-start rounded-md border border-foreground/20 px-4 text-sm"><Download className="h-4 w-4" />Download PDF again</button>}
    <NotificationModal open={confirmClear} title="Clear this form?" message="This clears the answers entered on this device. Submitted PDFs are not affected." tone="warning" actionLabel="Clear form" cancelLabel="Keep answers" actionTone="danger" onClose={() => setConfirmClear(false)} onCancel={() => setConfirmClear(false)} onAction={() => void clearForm()} />
    <NotificationModal open={Boolean(successMessage)} title="Form submitted" message={successMessage} tone="success" actionLabel="Done" onClose={() => setSuccessMessage("")} />
  </div>;
}
