"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Loader2, Send } from "lucide-react";
import { HtmlFormView, type HtmlTableValues } from "@/components/forms/HtmlFormView";
import { dbClearDraft, dbGetDraft, dbPutDraft } from "@/lib/client/formsDb";
import { apiUrl } from "@/lib/client/apiBase";
import { isAppOffline } from "@/lib/client/appOffline";
import { generatePdfBlobFromElement } from "@/lib/pdfGenerator";
import { collectHtmlFormFields, resolveHtmlFormOrientation } from "@/lib/documents/htmlFormSchema";
import type { DocumentTemplateV1 } from "@/types/documentForms";
import type { HtmlFormDocument } from "@/types/htmlForm";

function initialTableValues(layout: HtmlFormDocument): HtmlTableValues {
  const tables: HtmlTableValues = {};
  for (const page of layout.pages) for (const section of page.sections) for (const block of section.blocks) {
    if (block.type === "table") tables[block.key] = Array.from({ length: block.initialRows }, () => Object.fromEntries(block.columns.map((column) => [column.key, ""])));
  }
  return tables;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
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
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [tableValues, setTableValues] = useState<HtmlTableValues>(() => layout ? initialTableValues(layout) : {});
  const [hydrated, setHydrated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [completedPdf, setCompletedPdf] = useState<Blob | null>(null);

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

  async function submit() {
    if (!layout || !formRef.current) return;
    const missing = collectHtmlFormFields(layout).find((field) => {
      const value = values[field.key];
      return Boolean(field.required && isMissingRequiredValue(field, value));
    });
    if (missing) {
      setError(`${missing.label} is required.`);
      return;
    }
    setSubmitting(true);
    setError("");
    setStatus("");
    formRef.current.classList.add("pdf-exporting");
    try {
      const blob = await generatePdfBlobFromElement(formRef.current, { orientation: resolveHtmlFormOrientation(layout), scale: 2.5, documentTitle: schema.title });
      setCompletedPdf(blob);
      const filename = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
      if (!accessToken || isAppOffline()) {
        downloadBlob(blob, filename);
        setStatus("PDF downloaded. Connect to submit it to Google Drive.");
        return;
      }
      const form = new FormData();
      form.set("tenantSlug", tenantSlug);
      form.set("templateId", templateId);
      form.set("filename", filename);
      form.set("file", new File([blob], filename, { type: "application/pdf" }));
      const response = await fetch(apiUrl("/api/templates/document-submit"), {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        downloadBlob(blob, filename);
        throw new Error(`${result.error || "Google Drive upload failed."} A copy was downloaded to this device.`);
      }
      await dbClearDraft(tenantSlug, templateId, initialAuditId);
      setStatus(result.status === "queued"
        ? "Completed PDF queued for Google Drive. It will stay in temporary storage until Drive confirms the upload."
        : "Completed PDF saved to Google Drive.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the completed PDF.");
    } finally {
      formRef.current?.classList.remove("pdf-exporting");
      setSubmitting(false);
    }
  }

  if (!layout) return <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">This rebuilt form is missing its layout description.</div>;
  return <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 pb-24 sm:pb-6">
    <div className="sticky top-0 z-20 flex items-center justify-between rounded-lg border border-foreground/15 bg-background/95 px-3 py-2 shadow-sm backdrop-blur">
      <div><h1 className="text-sm font-semibold">{schema.title}</h1><p className="text-xs text-foreground/60">Draft saves on this device</p></div>
      <button type="button" disabled={submitting || !hydrated} onClick={() => void submit()} className="inline-flex h-9 items-center gap-2 rounded bg-foreground px-3 text-xs font-semibold text-background disabled:opacity-50">
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{submitting ? "Submitting…" : "Submit form"}
      </button>
    </div>
    <HtmlFormView ref={formRef} documentLayout={layout} interactive values={values} tableValues={tableValues} onValueChange={onValueChange} onTableValueChange={onTableValueChange} onAddRow={onAddRow} />
    {status && <p aria-live="polite" className="text-xs text-foreground/60">{status}</p>}
    {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    {completedPdf && <button type="button" onClick={() => downloadBlob(completedPdf, `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`)} className="inline-flex h-10 items-center justify-center gap-2 self-start rounded-md border border-foreground/20 px-4 text-sm"><Download className="h-4 w-4" />Download PDF again</button>}
  </div>;
}
