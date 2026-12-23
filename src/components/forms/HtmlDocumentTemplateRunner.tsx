"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import SignatureCanvas from "react-signature-canvas";
import Image from "next/image";
import { Download, ImagePlus, Loader2, RotateCcw, RotateCw, Send, Trash2 } from "lucide-react";
import { NotificationModal } from "@/components/NotificationModal";
import { sanitizeHtmlForPreview } from "@/components/forms/RestrictedHtmlPreview";
import { apiUrl } from "@/lib/client/apiBase";
import { dbClearDraft, dbEnqueueOutbox, dbGetDraft, dbPutDraft } from "@/lib/client/formsDb";
import { downloadSubmittedPdf } from "@/lib/client/documentPdfSubmissions";
import { addOfflineSubmittedForm, flushAuditSyncQueue, notifyAuditOutboxChanged } from "@/lib/client/auditSyncQueue";
import { resolveClientSubmissionId, withClientSubmissionId } from "@/lib/submissionMeta";
import { writeAuditReportSnapshot } from "@/lib/client/auditReportSnapshot";
import { compressPhotoEvidence } from "@/lib/photoEvidenceImage";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";
import { isAppOffline } from "@/lib/client/appOffline";
import { buildPrintHtml, generateNativeHtmlDocumentPdf, printHtmlDocumentOffline } from "@/lib/documents/htmlDocumentPrint";
import { cropSignatureCanvas, SIGNATURE_CANVAS_PEN } from "@/lib/signatureCanvasProps";
import type { HtmlDocumentTemplateV1 } from "@/types/htmlDocument";

type Props = {
  tenantSlug: string;
  templateId: string;
  initialAuditId?: string;
  accessToken: string;
  schema: HtmlDocumentTemplateV1;
};

type FieldValues = Record<string, unknown>;

function isSignatureField(field: HtmlDocumentTemplateV1["fields"][number] | undefined) {
  if (!field) return false;
  if (field.type === "signature") return true;
  return field.type === "text" && /\b(signature|signed by|sign off|sign-off|prepared by|checked by|verified by|reviewed by|approved by|authorized by|authorised by|inspected by)\b/i.test(`${field.id} ${field.label}`.replace(/[_-]+/g, " "));
}

function isPhotoField(field: HtmlDocumentTemplateV1["fields"][number] | undefined) {
  if (!field) return false;
  return field.type === "photo" || /\b(photo|photograph|picture|image|evidence attachment|attach evidence|upload evidence)\b/i.test(`${field.id} ${field.label}`.replace(/[_-]+/g, " "));
}

function readControl(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): unknown {
  return control.tagName.toLowerCase() === "input" && (control as HTMLInputElement).type === "checkbox" ? (control as HTMLInputElement).checked : control.value;
}

function writeControl(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: unknown) {
  if (control.tagName.toLowerCase() === "input" && (control as HTMLInputElement).type === "file") return;
  if (control.tagName.toLowerCase() === "input" && (control as HTMLInputElement).type === "checkbox") (control as HTMLInputElement).checked = value === true || value === "true" || value === "on";
  else control.value = value == null ? "" : String(value);
}

function fitTextarea(textarea: HTMLTextAreaElement) {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(textarea.scrollHeight, 30)}px`;
}

async function photoToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file for photo evidence.");
  if (file.size > 15 * 1024 * 1024) throw new Error("Choose an image smaller than 15 MB.");
  return compressPhotoEvidence(file);
}

function HtmlDocumentFrame({ frameRef, html, title, orientation, fields, values, locked, onValueChange, onPhotoError, onSignatureRequest }: {
  frameRef: RefObject<HTMLIFrameElement | null>;
  html: string;
  title: string;
  orientation: "portrait" | "landscape";
  fields: HtmlDocumentTemplateV1["fields"];
  values: FieldValues;
  locked: boolean;
  onValueChange: (id: string, value: unknown) => void;
  onPhotoError: (message: string) => void;
  onSignatureRequest: (id: string, label: string) => void;
}) {
  const currentValuesRef = useRef(values);
  const lockedRef = useRef(locked);
  const preview = useMemo(() => sanitizeHtmlForPreview(html), [html]);

  useEffect(() => { currentValuesRef.current = values; }, [values]);
  useEffect(() => { lockedRef.current = locked; }, [locked]);

  const syncValues = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    for (const control of Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-field]"))) {
      const id = control.getAttribute("data-field");
      if (!id) continue;
      control.disabled = locked;
      const field = fields.find((candidate) => candidate.id === id);
      if (isPhotoField(field) && control.tagName.toLowerCase() === "input") {
        (control as HTMLInputElement).type = "file";
        (control as HTMLInputElement).accept = "image/*";
      }
      const value = currentValuesRef.current[id];
      if (Object.prototype.hasOwnProperty.call(currentValuesRef.current, id)) writeControl(control, value);
      if (control instanceof HTMLTextAreaElement) fitTextarea(control);
      if (control.tagName.toLowerCase() === "input" && (control as HTMLInputElement).type === "file") {
        let image = Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-photo-preview]"))
          .find((candidate) => candidate.dataset.photoPreview === id) || null;
        if (typeof value === "string" && value.startsWith("data:image/")) {
          if (!image) {
            image = doc.createElement("img");
            image.dataset.photoPreview = id;
            image.alt = "Attached photo evidence";
            image.style.cssText = "display:block;max-width:100%;max-height:140px;object-fit:contain;margin-top:2px;border:0;border-radius:2px";
            control.insertAdjacentElement("afterend", image);
          }
          image.src = value;
        } else image?.remove();
      }
      if (isSignatureField(fields.find((field) => field.id === id)) && control.tagName.toLowerCase() === "input") {
        const input = control as HTMLInputElement;
        let image = Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-signature-preview]"))
          .find((candidate) => candidate.dataset.signaturePreview === id) || null;
        if (typeof value === "string" && value.startsWith("data:image/")) {
          input.value = "";
          if (!image) {
            image = doc.createElement("img");
            image.dataset.signaturePreview = id;
            image.alt = "Saved signature";
            image.style.cssText = "display:inline-block;max-width:100%;max-height:64px;object-fit:contain;vertical-align:middle;border:0";
            input.insertAdjacentElement("afterend", image);
          }
          image.src = value;
        } else image?.remove();
      }
    }
  }, [fields, frameRef, locked]);

  const handleLoad = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    syncValues();
    for (const field of fields) {
      const control = Array.from(doc.querySelectorAll<HTMLElement>("[data-field]"))
        .find((candidate) => candidate.getAttribute("data-field") === field.id);
      const cell = control?.closest<HTMLElement>("td, th");
      if (!control || !cell) continue;
      const cellFields = Array.from(cell.querySelectorAll<HTMLElement>("[data-field]"));
      if (cellFields.length !== 1) continue;
      cell.dataset.fieldTarget = field.id;
      cell.style.cursor = "pointer";
      cell.title = isSignatureField(field) ? `Tap anywhere in this cell to edit ${field.label}` : `Tap anywhere in this cell to enter ${field.label}`;
    }
    const update = (event: Event) => {
      if (lockedRef.current) return;
      const control = event.target;
      if (!control || typeof control !== "object" || !("tagName" in control)) return;
      const tagName = String((control as { tagName: string }).tagName).toLowerCase();
      if (!["input", "textarea", "select"].includes(tagName)) return;
      const fieldControl = control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      const id = fieldControl.getAttribute("data-field");
      if (!id) return;
      if (fieldControl.tagName.toLowerCase() === "input" && (fieldControl as HTMLInputElement).type === "file") {
        const photoControl = fieldControl as HTMLInputElement;
        const file = photoControl.files?.[0];
        if (!file) return;
        void photoToDataUrl(file).then((value) => onValueChange(id, value)).catch((reason: unknown) => {
          photoControl.value = "";
          onPhotoError(reason instanceof Error ? reason.message : "Could not prepare this photo.");
        });
        return;
      }
      if (fieldControl instanceof HTMLTextAreaElement) fitTextarea(fieldControl);
      onValueChange(id, readControl(fieldControl));
    };
    const requestSignature = (event: MouseEvent) => {
      if (lockedRef.current) return;
      const target = event.target;
      if (!target || typeof target !== "object" || !("closest" in target)) return;
      const element = target as Element;
      const directControl = element.closest<HTMLElement>("[data-field]");
      const fieldCell = element.closest<HTMLElement>("[data-field-target]");
      const fieldControl = directControl || fieldCell?.querySelector<HTMLElement>("[data-field]");
      const id = directControl?.getAttribute("data-field") || fieldCell?.dataset.fieldTarget || fieldControl?.getAttribute("data-field");
      const field = id ? fields.find((candidate) => candidate.id === id) : undefined;
      if (!field || !fieldControl) return;
      if (isSignatureField(field)) {
        event.preventDefault();
        onSignatureRequest(field.id, field.label);
      } else if (!directControl) {
        event.preventDefault();
        const tagName = fieldControl.tagName.toLowerCase();
        const inputType = tagName === "input" ? (fieldControl as HTMLInputElement).type : "";
        if (tagName === "select" || ["checkbox", "file", "date", "time"].includes(inputType)) fieldControl.click();
        else fieldControl.focus();
      }
    };
    doc.addEventListener("click", requestSignature);
    doc.addEventListener("input", update);
    doc.addEventListener("change", update);
    doc.defaultView?.addEventListener("resize", () => doc.querySelectorAll<HTMLTextAreaElement>("textarea[data-field]").forEach(fitTextarea));
  }, [fields, frameRef, locked, onPhotoError, onSignatureRequest, onValueChange, syncValues]);

  useEffect(() => { syncValues(); }, [syncValues, values, locked]);

  return <div className="overflow-auto rounded-xl border border-foreground/15 bg-white">
    <div className="flex items-center justify-between gap-3 border-b border-foreground/10 bg-background px-3 py-2 text-xs"><span className="font-medium">{title}</span><span className="text-foreground/55">{preview.fieldCount} fillable fields</span></div>
    {preview.warnings.length > 0 && <p className="border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">{preview.warnings.join(" ")}</p>}
    <iframe ref={frameRef} title={`Fill ${title}`} sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={preview.html} onLoad={handleLoad} style={{ width: "100%" }} data-orientation={orientation} className="block h-[min(1100px,calc(100dvh-11rem))] min-h-[620px] bg-white" />
  </div>;
}

async function requestPrintQualityPdf(input: {
  tenantSlug: string;
  templateId: string;
  accessToken: string;
  orientation: "portrait" | "landscape";
  values: FieldValues;
  photoEvidence: string[];
  schemaSnapshot: HtmlDocumentTemplateV1;
}): Promise<Blob> {
  const response = await fetch(apiUrl("/api/templates/html-document-render-pdf"), {
    method: "POST",
    headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ tenantSlug: input.tenantSlug, templateId: input.templateId, orientation: input.orientation, values: input.values, photoEvidence: input.photoEvidence, schemaSnapshot: input.schemaSnapshot }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(result.error || "Print-quality PDF rendering is unavailable.");
  }
  const blob = await response.blob();
  if (blob.type !== "application/pdf" || blob.size < 5) throw new Error("Print-quality PDF rendering returned an invalid file.");
  return blob;
}

export function HtmlDocumentTemplateRunner({ tenantSlug, templateId, initialAuditId, accessToken, schema }: Props) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [orientation, setOrientation] = useState(schema.orientation);
  const [values, setValues] = useState<FieldValues>({});
  const [hydrated, setHydrated] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [photoEvidence, setPhotoEvidence] = useState<string[]>([]);
  const [signatureTarget, setSignatureTarget] = useState<{ id: string; label: string } | null>(null);
  const [signatureMethod, setSignatureMethod] = useState<"draw" | "type">("draw");
  const [signatureHasDrawing, setSignatureHasDrawing] = useState(false);
  const [typedSignature, setTypedSignature] = useState("");
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const signatureCanvasRef = useRef<SignatureCanvas | null>(null);
  const submitGuardRef = useRef(false);

  useEffect(() => {
    let active = true;
    void dbGetDraft(tenantSlug, templateId, initialAuditId).then((draft) => {
      if (!active) return;
      const stored = draft?.payload?.__htmlDocumentValues;
      if (stored && typeof stored === "object" && !Array.isArray(stored)) setValues(stored as FieldValues);
      const storedOrientation = draft?.payload?.__htmlDocumentOrientation;
      if (storedOrientation === "portrait" || storedOrientation === "landscape") setOrientation(storedOrientation);
      const storedPhotos = draft?.payload?.__htmlDocumentPhotoEvidence;
      if (Array.isArray(storedPhotos)) setPhotoEvidence(storedPhotos.filter((photo): photo is string => typeof photo === "string" && photo.startsWith("data:image/" )).slice(0, 8));
      setHydrated(true);
    }).catch(() => { if (active) setHydrated(true); });
    return () => { active = false; };
  }, [tenantSlug, templateId, initialAuditId]);

  useEffect(() => {
    if (!hydrated) return;
    const timeout = window.setTimeout(() => {
      void dbPutDraft({ tenantSlug, templateId, auditId: initialAuditId || null, payload: { __htmlDocumentValues: values, __htmlDocumentPhotoEvidence: photoEvidence, __htmlDocumentOrientation: orientation } })
        .then(() => setStatus("Draft saved on this device."));
    }, 650);
    return () => window.clearTimeout(timeout);
  }, [hydrated, tenantSlug, templateId, initialAuditId, values, photoEvidence, orientation]);

  const onValueChange = useCallback((id: string, value: unknown) => {
    setValues((current) => current[id] === value ? current : { ...current, [id]: value });
    setStatus("");
  }, []);

  const onPhotoError = useCallback((message: string) => setError(message), []);

  const onSignatureRequest = useCallback((id: string, label: string) => {
    const value = values[id];
    setSignatureHasDrawing(false);
    setTypedSignature(typeof value === "string" && !value.startsWith("data:image/") ? value : "");
    setSignatureMethod(typeof value === "string" && value && !value.startsWith("data:image/") ? "type" : "draw");
    setSignatureTarget({ id, label });
  }, [values]);

  async function addPhotoEvidence(files: FileList | null) {
    if (!files?.length) return;
    const available = Math.max(0, 8 - photoEvidence.length);
    if (!available) { setError("You can attach up to 8 photo evidence images."); return; }
    try {
      const selected = Array.from(files).slice(0, available);
      const compressed = await Promise.all(selected.map((file) => compressPhotoEvidence(file)));
      setPhotoEvidence((current) => [...current, ...compressed].slice(0, 8));
      if (files.length > available) setStatus("Added photos up to the 8-photo limit. Remove a photo to add another.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the selected photos.");
    }
  }

  function saveSignature() {
    if (!signatureTarget) return;
    const value = signatureMethod === "draw"
      ? signatureCanvasRef.current && !signatureCanvasRef.current.isEmpty() ? cropSignatureCanvas(signatureCanvasRef.current.getCanvas()) : ""
      : typedSignature.trim();
    onValueChange(signatureTarget.id, value);
    setSignatureTarget(null);
  }

  async function clearForm() {
    setValues({});
    setSubmitted(false);
    setPhotoEvidence([]);
    setOrientation(schema.orientation);
    setError("");
    setSuccessMessage("");
    setConfirmClear(false);
    setStatus("Form cleared. You can start a fresh entry.");
    await dbClearDraft(tenantSlug, templateId, initialAuditId).catch(() => {});
  }

  async function submit() {
    if (submitGuardRef.current || submitted) return;
    const missing = schema.fields.find((field) => field.required && (values[field.id] == null || values[field.id] === "" || values[field.id] === false));
    if (missing) { setError(`${missing.label} is required.`); return; }
    if (!hydrated) { setError("The form is still loading. Try again in a moment."); return; }
    submitGuardRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const clientSubmissionId = resolveClientSubmissionId({
        tenantSlug,
        templateId,
        draftAuditId: initialAuditId,
        existingPayload: {},
      });
      const payload = withClientSubmissionId({
        __htmlDocumentValues: values,
        __htmlDocumentPhotoEvidence: photoEvidence,
        __htmlDocumentOrientation: orientation,
        __htmlDocumentSchemaSnapshot: schema,
      }, clientSubmissionId);
      const queued = await dbEnqueueOutbox({
        tenantSlug,
        templateId,
        mode: "submit",
        auditId: initialAuditId || undefined,
        payload,
      });
      if (!queued) throw new Error("Could not save this submission on the device. Please try again.");

      notifyAuditOutboxChanged();
      const pendingId = `pending:${queued.id}`;
      writeAuditReportSnapshot(tenantSlug, pendingId, {
        title: schema.title || "Form",
        status: "SUBMITTED",
        tenantName: tenantSlug,
        templateId,
        payload,
        schema,
      });
      addOfflineSubmittedForm({
        queueId: queued.id,
        tenantSlug,
        templateId,
        templateTitle: schema.title,
        payload,
      });
      setSubmitted(true);
      await dbClearDraft(tenantSlug, templateId, initialAuditId);
      setStatus(isAppOffline() || !navigator.onLine || !accessToken ? "Saved on this device. Waiting for a connection to sync." : "Saved on this device. Syncing in the background.");
      setSuccessMessage(isAppOffline() || !navigator.onLine || !accessToken
        ? "Your form is saved on this device and will sync when a connection is available."
        : "Your form is saved and syncing. Google Drive backup will follow when available. You can export a PDF separately.");
      if (accessToken && navigator.onLine && !isAppOffline()) void flushAuditSyncQueue(accessToken).catch(() => {});
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the submitted form.");
    } finally {
      submitGuardRef.current = false;
      setSubmitting(false);
    }
  }

  async function exportPdf() {
    if (!hydrated || exporting) return;
    setExporting(true);
    setError("");
    setStatus("Creating PDF for download…");
    const printHtml = buildPrintHtml(schema, values, orientation, photoEvidence);
    try {
      const nativeApp = isCapacitorNativeApp();
      let blob: Blob;
      if (nativeApp) {
        try {
          if (!accessToken) throw new Error("Offline renderer selected.");
          blob = await requestPrintQualityPdf({ tenantSlug, templateId, accessToken, values, photoEvidence, orientation, schemaSnapshot: schema });
        } catch {
          blob = await generateNativeHtmlDocumentPdf(printHtml, schema.title, orientation);
        }
      } else if (accessToken && navigator.onLine && !isAppOffline()) {
        blob = await requestPrintQualityPdf({ tenantSlug, templateId, accessToken, values, photoEvidence, orientation, schemaSnapshot: schema });
      } else {
        printHtmlDocumentOffline(printHtml);
        setStatus("Choose Save as PDF in the print window.");
        return;
      }
      const filename = `${schema.title.replace(/[^a-z0-9-_ ]/gi, "").trim() || "completed-form"}.pdf`;
      await downloadSubmittedPdf(blob, filename);
      setStatus("PDF downloaded to your device.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not create the PDF.");
      setStatus("");
    } finally {
      setExporting(false);
    }
  }

  return <div className="mx-auto flex w-full max-w-full flex-col gap-3 pb-24 sm:pb-6">
    <div className="sticky top-0 z-20 flex items-center justify-between gap-3 rounded-lg border border-foreground/15 bg-background/95 px-3 py-2 shadow-sm backdrop-blur">
      <div className="min-w-0"><h1 className="truncate text-sm font-semibold">{schema.title}</h1><p className="text-xs text-foreground/60">{submitted ? "Submitted and saved on this device" : hydrated ? "Draft saves on this device" : "Restoring your draft…"}</p></div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2"><button type="button" disabled={submitting || exporting || submitted || !hydrated || photoEvidence.length >= 8} onClick={() => photoInputRef.current?.click()} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/70 disabled:opacity-50"><ImagePlus className="h-3.5 w-3.5" /><span className="hidden sm:inline">Add photo</span></button><input ref={photoInputRef} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(event) => { void addPhotoEvidence(event.currentTarget.files); event.currentTarget.value = ""; }} /><button type="button" disabled={submitting || exporting || submitted || !hydrated} onClick={() => setOrientation((current) => current === "portrait" ? "landscape" : "portrait")} aria-label={`Switch to ${orientation === "portrait" ? "landscape" : "portrait"} orientation`} title={`Switch to ${orientation === "portrait" ? "landscape" : "portrait"}`} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/70 disabled:opacity-50"><RotateCw className="h-3.5 w-3.5" /><span className="capitalize">{orientation}</span></button><button type="button" disabled={submitting || exporting || submitted || !hydrated} onClick={() => setConfirmClear(true)} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/15 bg-background px-2.5 text-xs font-medium text-foreground/70 disabled:opacity-50"><RotateCcw className="h-3.5 w-3.5" />Clear</button><button type="button" disabled={submitting || exporting || !hydrated} onClick={() => void exportPdf()} className="inline-flex h-9 items-center gap-1.5 rounded border border-foreground/20 bg-background px-3 text-xs font-medium disabled:opacity-50">{exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}{exporting ? "Creating PDF…" : "Export PDF"}</button><button type="button" disabled={submitting || exporting || submitted || !hydrated} onClick={() => void submit()} className="inline-flex h-9 items-center gap-2 rounded bg-foreground px-3 text-xs font-semibold text-background disabled:opacity-50">{submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}{submitting ? "Submitting…" : submitted ? "Submitted" : "Submit form"}</button></div>
    </div>
    <div className="w-full overflow-auto rounded-xl border border-foreground/10 bg-foreground/[0.025] p-2 sm:p-4"><HtmlDocumentFrame frameRef={frameRef} html={schema.html} title={schema.title} orientation={orientation} fields={schema.fields} values={values} locked={submitted} onValueChange={onValueChange} onPhotoError={onPhotoError} onSignatureRequest={onSignatureRequest} /></div>
    {photoEvidence.length > 0 && <section aria-label="Photo evidence" className="rounded-xl border border-foreground/15 bg-background p-3 sm:p-4"><div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">Photo evidence</h2><p className="text-xs text-foreground/60">These photos are saved with the form data and added to PDF exports.</p></div><span className="text-xs text-foreground/60">{photoEvidence.length}/8</span></div><div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{photoEvidence.map((photo, index) => <div key={`evidence_${index}`} className="relative overflow-hidden rounded-md border border-foreground/15"><div className="aspect-[4/3] bg-foreground/[0.03]"><Image src={photo} alt={`Photo evidence ${index + 1}`} width={1280} height={960} unoptimized className="h-full w-full object-contain" /></div><div className="flex items-center justify-between px-2 py-1.5 text-xs"><span>Photo {index + 1}</span><button type="button" disabled={submitting || exporting} aria-label={`Remove photo ${index + 1}`} onClick={() => setPhotoEvidence((current) => current.filter((_, itemIndex) => itemIndex !== index))} className="rounded p-1 text-foreground/60 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" /></button></div></div>)}</div></section>}
    {status && <p aria-live="polite" className="text-xs text-foreground/60">{status}</p>}
    {signatureTarget && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSignatureTarget(null); }}><section role="dialog" aria-modal="true" aria-labelledby="html-signature-title" className="w-full max-w-lg rounded-2xl bg-background p-5 shadow-2xl"><div className="flex items-start justify-between gap-4"><div><h2 id="html-signature-title" className="text-lg font-semibold">Complete sign-off</h2><p className="mt-1 text-sm text-foreground/60">{signatureTarget.label}</p></div><button type="button" aria-label="Close signature dialog" onClick={() => setSignatureTarget(null)} className="rounded p-1 text-foreground/60">×</button></div><div className="mt-4 flex gap-2"><button type="button" aria-pressed={signatureMethod === "draw"} onClick={() => setSignatureMethod("draw")} className={`rounded-md border px-3 py-2 text-sm ${signatureMethod === "draw" ? "border-foreground/40 bg-foreground/[0.06]" : "border-foreground/15"}`}>Draw signature</button><button type="button" aria-pressed={signatureMethod === "type"} onClick={() => setSignatureMethod("type")} className={`rounded-md border px-3 py-2 text-sm ${signatureMethod === "type" ? "border-foreground/40 bg-foreground/[0.06]" : "border-foreground/15"}`}>Type name</button></div>{signatureMethod === "draw" ? <div className="relative mt-3 h-48 overflow-hidden rounded-lg border border-foreground/20 bg-white"><SignatureCanvas key={signatureTarget.id} ref={signatureCanvasRef} {...SIGNATURE_CANVAS_PEN} backgroundColor="rgba(255,255,255,0)" onBegin={() => setSignatureHasDrawing(true)} canvasProps={{ className: "relative z-10 h-full w-full touch-none", "aria-label": "Draw signature here" }} />{!signatureHasDrawing && <span className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center text-sm text-slate-400">Draw signature here</span>}</div> : <input autoFocus type="text" value={typedSignature} onChange={(event) => setTypedSignature(event.target.value)} placeholder="Type full name" className="mt-3 h-12 w-full rounded-lg border border-foreground/20 bg-background px-3 text-sm" />}<div className="mt-4 flex justify-between"><button type="button" onClick={() => { if (signatureMethod === "draw") { signatureCanvasRef.current?.clear(); setSignatureHasDrawing(false); } else setTypedSignature(""); }} className="rounded-md px-3 py-2 text-sm text-foreground/65">Clear</button><div className="flex gap-2"><button type="button" onClick={() => setSignatureTarget(null)} className="rounded-md border border-foreground/15 px-3 py-2 text-sm">Cancel</button><button type="button" onClick={saveSignature} className="rounded-md bg-foreground px-4 py-2 text-sm font-semibold text-background">Save</button></div></div></section></div>}
    <NotificationModal open={confirmClear} title="Clear this form?" message="This clears the answers entered on this device. Submitted forms and Drive backups are not affected." tone="warning" actionLabel="Clear form" cancelLabel="Keep answers" actionTone="danger" onClose={() => setConfirmClear(false)} onCancel={() => setConfirmClear(false)} onAction={() => void clearForm()} />
    <NotificationModal open={Boolean(error)} title="Something needs attention" message={error} tone="error" actionLabel="Got it" onClose={() => setError("")} />
    <NotificationModal open={Boolean(successMessage)} title="Form submitted" message={successMessage} tone="success" actionLabel="Done" onClose={() => setSuccessMessage("")} />
  </div>;
}
