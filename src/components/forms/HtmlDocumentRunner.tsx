"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ImagePlus, Loader2, Plus, RotateCcw, Send, Trash2, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { NotificationModal } from "@/components/NotificationModal";
import { HtmlFormView, type HtmlTableValues } from "@/components/forms/HtmlFormView";
import { dbClearDraft, dbGetDraft, dbPutDraft } from "@/lib/client/formsDb";
import { downloadSubmittedPdf, queueDocumentPdfSubmission } from "@/lib/client/documentPdfSubmissions";
import { upsertCachedAuditRow } from "@/lib/client/auditsListCache";
import { generateHtmlFormVectorPdf } from "@/lib/htmlFormPdfExport";
import { compressPhotoEvidence } from "@/lib/photoEvidenceImage";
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
  const { user } = useAuth();
  const layout = schema.htmlForm;
  const formRef = useRef<HTMLDivElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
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
  const [photoEvidence, setPhotoEvidence] = useState<string[]>([]);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const [preparingPhotos, setPreparingPhotos] = useState(false);
  const [photoPreview, setPhotoPreview] = useState<{ src: string; index: number } | null>(null);

  useEffect(() => {
    let active = true;
    void dbGetDraft(tenantSlug, templateId, initialAuditId).then((draft) => {
      if (!active) return;
      const payload = draft?.payload;
      if (payload && typeof payload === "object") {
        const savedValues = payload.__htmlFormValues;
        const savedTables = payload.__htmlFormTables;
        const savedPhotos = payload.__htmlFormPhotoEvidence;
        if (savedValues && typeof savedValues === "object" && !Array.isArray(savedValues)) setValues(savedValues as Record<string, unknown>);
        if (savedTables && typeof savedTables === "object" && !Array.isArray(savedTables) && layout) setTableValues({ ...initialTableValues(layout), ...(savedTables as HtmlTableValues) });
        if (Array.isArray(savedPhotos)) setPhotoEvidence(savedPhotos.filter((photo): photo is string => typeof photo === "string" && photo.startsWith("data:image/")));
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
        payload: { __htmlFormValues: values, __htmlFormTables: tableValues, __htmlFormPhotoEvidence: photoEvidence },
      }).then(() => setStatus("Draft saved on this device."));
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [hydrated, tenantSlug, templateId, initialAuditId, values, tableValues, photoEvidence]);

  async function addPhotoEvidence(files: FileList | null) {
    if (!files?.length) return;
    setPreparingPhotos(true);
    setError("");
    setStatus("");
    try {
      const available = Math.max(0, 8 - photoEvidence.length);
      if (!available) throw new Error("You can attach up to 8 photos to a form.");
      const selected = Array.from(files);
      const chosen = selected.slice(0, available);
      const compressed = await Promise.all(chosen.map((file) => compressPhotoEvidence(file)));
      setPhotoEvidence((current) => [...current, ...compressed].slice(0, 8));
      setCompletedPdf(null);
      if (selected.length > available) setStatus("Added photos up to the 8-photo limit. Remove a photo to add another.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the selected photos.");
    } finally {
      setPreparingPhotos(false);
      setPhotoMenuOpen(false);
    }
  }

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
    setPhotoEvidence([]);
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
      const blob = await generateHtmlFormVectorPdf(layout, values, tableValues, schema.title, photoEvidence);
      setCompletedPdf(blob);
      const filename = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
      const submission = await queueDocumentPdfSubmission({
        tenantSlug,
        templateId,
        templateTitle: schema.title,
        filename,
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
        filename,
        devicePending: true,
      });
      await dbClearDraft(tenantSlug, templateId, initialAuditId);
      setSuccessMessage("Your completed PDF is saved on this device and is appearing in Submitted Forms while it syncs.");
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
    <div className="html-form-action-toolbar sticky z-20 flex items-center justify-between rounded-lg border border-foreground/15 bg-background/95 px-3 py-2 shadow-sm backdrop-blur">
      <div><h1 className="text-sm font-semibold">{schema.title}</h1><p className="text-xs text-foreground/60">{process.env.NODE_ENV !== "production" ? "Local vector test · upload paused" : "Draft saves on this device"}</p></div>
      <div className="flex items-center gap-2">
      <div className="relative">
        <button type="button" disabled={submitting || !hydrated || preparingPhotos || photoEvidence.length >= 8} onClick={() => setPhotoMenuOpen((open) => !open)} aria-label="Add to form" aria-expanded={photoMenuOpen} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/80 disabled:opacity-50">
          {preparingPhotos ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}<span className="hidden sm:inline">Add</span>
        </button>
        {photoMenuOpen && <div className="absolute right-0 top-11 z-30 min-w-44 rounded-lg border border-foreground/15 bg-background p-1 shadow-lg">
          <button type="button" onClick={() => photoInputRef.current?.click()} className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm hover:bg-foreground/5"><ImagePlus className="h-4 w-4" />Photo evidence</button>
        </div>}
        <input ref={photoInputRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(event) => { void addPhotoEvidence(event.currentTarget.files); event.currentTarget.value = ""; }} />
      </div>
      <button type="button" disabled={submitting || !hydrated} onClick={() => setConfirmClear(true)} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/70 disabled:opacity-50">
        <RotateCcw className="h-3.5 w-3.5" />Clear form
      </button>
      <button type="button" disabled={submitting || !hydrated} onClick={() => void submit()} className="inline-flex h-9 items-center gap-2 rounded bg-foreground px-3 text-xs font-semibold text-background disabled:opacity-50">
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{submitting ? "Submitting…" : "Submit form"}
      </button>
      </div>
    </div>
    <HtmlFormView ref={formRef} documentLayout={layout} interactive values={values} tableValues={tableValues} onValueChange={onValueChange} onTableValueChange={onTableValueChange} onAddRow={onAddRow} />
    {photoEvidence.length > 0 && <section aria-label="Photo evidence" className="rounded-lg border border-foreground/15 bg-background p-3 sm:p-4">
      <div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">Photo evidence</h2><p className="text-xs text-foreground/60">Included after the form in the submitted PDF.</p></div><span className="text-xs text-foreground/60">{photoEvidence.length}/8</span></div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{photoEvidence.map((photo, index) => <div key={`evidence_${index}`} className="relative overflow-hidden rounded-md border border-foreground/15">
        <button type="button" onClick={() => setPhotoPreview({ src: photo, index })} aria-label={`Open photo evidence ${index + 1}`} className="block aspect-[4/3] w-full bg-foreground/[0.03]">
          {/* eslint-disable-next-line @next/next/no-img-element */}<img src={photo} alt={`Photo evidence ${index + 1}`} className="h-full w-full object-contain" />
        </button>
        <div className="flex items-center justify-between px-2 py-1.5 text-xs"><span>Photo {index + 1}</span><button type="button" disabled={submitting} aria-label={`Remove photo ${index + 1}`} onClick={() => { setPhotoEvidence((current) => current.filter((_, itemIndex) => itemIndex !== index)); setCompletedPdf(null); }} className="rounded p-1 text-foreground/60 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /></button></div>
      </div>)}</div>
    </section>}
    {photoPreview && <div role="dialog" aria-modal="true" aria-label={`Photo evidence ${photoPreview.index + 1}`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPhotoPreview(null)}>
      <button type="button" autoFocus onClick={() => setPhotoPreview(null)} aria-label="Close photo preview" className="absolute right-4 top-4 rounded-full bg-white/95 p-2 text-slate-900 shadow"><X className="h-5 w-5" /></button>
      {/* eslint-disable-next-line @next/next/no-img-element */}<img src={photoPreview.src} alt={`Photo evidence ${photoPreview.index + 1}`} onClick={(event) => event.stopPropagation()} className="max-h-[90vh] max-w-[94vw] object-contain shadow-2xl" />
    </div>}
    {status && <p aria-live="polite" className="text-xs text-foreground/60">{status}</p>}
    {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    {completedPdf && <button type="button" onClick={() => void downloadSubmittedPdf(completedPdf, completedFilename)} className="inline-flex h-10 items-center justify-center gap-2 self-start rounded-md border border-foreground/20 px-4 text-sm"><Download className="h-4 w-4" />Download PDF again</button>}
    <NotificationModal open={confirmClear} title="Clear this form?" message="This clears the answers entered on this device. Submitted PDFs are not affected." tone="warning" actionLabel="Clear form" cancelLabel="Keep answers" actionTone="danger" onClose={() => setConfirmClear(false)} onCancel={() => setConfirmClear(false)} onAction={() => void clearForm()} />
    <NotificationModal open={Boolean(successMessage)} title="Form submitted" message={successMessage} tone="success" actionLabel="Done" onClose={() => setSuccessMessage("")} />
  </div>;
}
