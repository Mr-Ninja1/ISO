"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import SignatureCanvas from "react-signature-canvas";
import { compressPhotoEvidence } from "@/lib/photoEvidenceImage";
import { cropSignatureCanvas } from "@/lib/signatureCanvasProps";
import type { DocumentField, DocumentPage, DocumentTable, NormalizedBox } from "@/types/documentForms";

function previewFontSize(viewportWidth: number, maxPx: number, zoom: number) {
  return `clamp(8px, min(${viewportWidth * zoom}vw, ${maxPx * zoom}px), ${maxPx * zoom}px)`;
}

type FieldHintTarget = { label: string; box: NormalizedBox };

function distanceToBox(x: number, y: number, box: NormalizedBox) {
  const dx = Math.max(box[0] - x, 0, x - box[2]);
  const dy = Math.max(box[1] - y, 0, y - box[3]);
  return Math.hypot(dx, dy);
}

function CheckboxMarkControl({
  label,
  value,
  onChange,
  style,
  showTarget = false,
}: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  style: CSSProperties;
  showTarget?: boolean;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const mark = value === "cross" ? "×" : value === true || value === "true" || value === "on" || value === "check" ? "✓" : "";

  useEffect(() => {
    if (!menu) return;
    const close = (event: globalThis.PointerEvent) => {
      if (!buttonRef.current?.contains(event.target as Node) && !(event.target as Element)?.closest?.("[data-checkbox-mark-menu]")) setMenu(null);
    };
    const closeOnScroll = () => setMenu(null);
    document.addEventListener("pointerdown", close);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnScroll);
    return () => {
      document.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnScroll);
    };
  }, [menu]);

  function openMenu() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenu({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 152)),
      top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 124)),
    });
  }

  return <>
    <button
      ref={buttonRef}
      type="button"
      aria-label={`${label}: ${mark ? mark === "×" ? "cross" : "check mark" : "unchecked"}. Choose mark style`}
      title={`${label}: choose check mark or cross`}
      onClick={openMenu}
      className="absolute m-0 flex cursor-pointer items-center justify-center border-0 bg-transparent p-0 font-bold leading-none text-blue-900 hover:bg-blue-500/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
      style={style}
    >{mark || (showTarget ? <span aria-hidden="true" className="pointer-events-none block min-h-[5px] min-w-[5px] rounded-[1px] border border-slate-500/70 bg-white/70" style={{ width: "72%", height: "72%" }} /> : null)}</button>
    {menu && typeof document !== "undefined" ? createPortal(
      <div data-checkbox-mark-menu className="fixed z-[10000] flex min-w-36 flex-col rounded-md border border-slate-300 bg-white p-1 text-sm text-slate-900 shadow-xl" style={{ left: menu.left, top: menu.top }}>
        <button type="button" className="rounded px-3 py-2 text-left hover:bg-slate-100" onClick={() => { onChange("check"); setMenu(null); }}>✓ Check mark</button>
        <button type="button" className="rounded px-3 py-2 text-left hover:bg-slate-100" onClick={() => { onChange("cross"); setMenu(null); }}>× Cross</button>
        {mark && <button type="button" className="rounded px-3 py-2 text-left text-slate-600 hover:bg-slate-100" onClick={() => { onChange(false); setMenu(null); }}>Clear mark</button>}
      </div>,
      document.body,
    ) : null}
  </>;
}

function selectedOptionMark(value: unknown, optionId: string): "check" | "cross" | false {
  if (!Array.isArray(value)) {
    if (value === optionId) return "check";
    if (value && typeof value === "object" && "id" in value && value.id === optionId) return "mark" in value && value.mark === "cross" ? "cross" : "check";
    return false;
  }
  const entry = value.find((item) => item === optionId || Boolean(item && typeof item === "object" && "id" in item && item.id === optionId));
  if (!entry) return false;
  return entry && typeof entry === "object" && "mark" in entry && entry.mark === "cross" ? "cross" : "check";
}

function updateSelectedOptionMark(value: unknown, optionId: string, mark: unknown, multiple: boolean) {
  if (!multiple) return mark === false || mark == null || mark === "" ? null : { id: optionId, mark: mark === "cross" ? "cross" : "check" };
  const entries = Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
  const selected = entries.flatMap((entry) => {
    if (entry === optionId || Boolean(entry && typeof entry === "object" && "id" in entry && entry.id === optionId)) return [];
    return [typeof entry === "string" ? { id: entry, mark: "check" } : entry];
  });
  if (mark === false || mark == null || mark === "") return selected;
  return [...selected, { id: optionId, mark: mark === "cross" ? "cross" : "check" }];
}

function ReviewFieldBox({
  id,
  label,
  box,
  index,
  containerRef,
  onClick,
  onBoxChange,
  onEditStart,
}: {
  id: string;
  label: string;
  box: NormalizedBox;
  index: number;
  containerRef: RefObject<HTMLDivElement | null>;
  onClick?: (id: string) => void;
  onBoxChange?: (id: string, box: NormalizedBox) => void;
  onEditStart?: () => void;
}) {
  const dragRef = useRef<{ pointerId: number; mode: "move" | "resize"; x: number; y: number; box: NormalizedBox } | null>(null);

  function start(event: PointerEvent<HTMLElement>, mode: "move" | "resize") {
    if (!onBoxChange) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.currentTarget.closest("button") || event.currentTarget;
    (target as HTMLElement).setPointerCapture(event.pointerId);
    onEditStart?.();
    dragRef.current = { pointerId: event.pointerId, mode, x: event.clientX, y: event.clientY, box: [...box] };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!drag || drag.pointerId !== event.pointerId || !rect || !rect.width || !rect.height) return;
    const dx = (event.clientX - drag.x) / rect.width;
    const dy = (event.clientY - drag.y) / rect.height;
    const minSize = 0.008;
    let next: NormalizedBox;
    if (drag.mode === "resize") {
      next = [drag.box[0], drag.box[1], Math.max(drag.box[0] + minSize, Math.min(1, drag.box[2] + dx)), Math.max(drag.box[1] + minSize, Math.min(1, drag.box[3] + dy))];
    } else {
      const width = drag.box[2] - drag.box[0];
      const height = drag.box[3] - drag.box[1];
      const x0 = Math.max(0, Math.min(1 - width, drag.box[0] + dx));
      const y0 = Math.max(0, Math.min(1 - height, drag.box[1] + dy));
      next = [x0, y0, x0 + width, y0 + height];
    }
    onBoxChange?.(id, next);
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  }

  return (
    <button
      type="button"
      onClick={() => onClick?.(id)}
      onPointerDown={(event) => start(event, "move")}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      title={`${label} (${Math.round((1) * 100)}% confidence). Drag to move; use the corner to resize.`}
      className={`absolute touch-none border border-amber-600/90 bg-yellow-300/30 text-[9px] font-semibold text-amber-950 hover:bg-yellow-300/60 ${onBoxChange ? "cursor-move" : ""}`}
      style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }}
    >
      {index + 1}
      {onBoxChange && <span onPointerDown={(event) => start(event, "resize")} className="absolute bottom-0 right-0 h-3 w-3 cursor-se-resize bg-amber-700" aria-label="Resize field" />}
    </button>
  );
}

function SignatureFieldOverlay({
  fieldId,
  label,
  box,
  value,
  onChange,
  allowText,
  fontSize,
}: {
  fieldId: string;
  label: string;
  box: NormalizedBox;
  value: unknown;
  onChange?: (fieldId: string, value: unknown) => void;
  allowText: boolean;
  fontSize: string;
}) {
  const signatureRef = useRef<SignatureCanvas>(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"draw" | "type">("draw");
  const [typedName, setTypedName] = useState("");
  const isImage = typeof value === "string" && value.startsWith("data:image/");

  useEffect(() => {
    if (open && mode === "draw" && isImage && signatureRef.current && typeof value === "string") {
      signatureRef.current.fromDataURL(value);
    }
  }, [isImage, mode, open, value]);

  function startEntry() {
    setMode(allowText && typeof value === "string" && value && !isImage ? "type" : "draw");
    setTypedName(typeof value === "string" && !isImage ? value : "");
    setOpen(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={startEntry}
        aria-label={`${label}: ${value ? "edit" : "add"} ${allowText ? "signature or name" : "signature"}`}
        title={allowText ? "Choose how to complete this sign-off" : "Draw signature"}
        className="absolute overflow-hidden border-b border-blue-500/60 bg-transparent text-left text-blue-900 hover:bg-blue-50/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
        style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%`, fontSize }}
      >
        {isImage ? <img src={value as string} alt="Saved signature" className="h-full w-full object-contain" /> : typeof value === "string" && value ? value : <span className="opacity-40">{allowText ? "Tap to sign or type name" : "Tap to sign"}</span>}
      </button>
      {open && typeof document !== "undefined" ? createPortal(
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-labelledby={`signature-title-${fieldId}`} className="w-full max-w-2xl rounded-xl bg-white p-5 text-slate-900 shadow-2xl">
            <div className="mb-4 flex items-start justify-between gap-4">
              <div><h2 id={`signature-title-${fieldId}`} className="text-lg font-semibold">{allowText ? "Complete sign-off" : "Draw your signature"}</h2><p className="text-sm text-slate-600">{label}</p></div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close signature dialog" className="rounded px-2 py-1 text-xl text-slate-500 hover:bg-slate-100">×</button>
            </div>
            {allowText && <div className="mb-4 flex gap-2" role="tablist" aria-label="Sign-off method">
              <button type="button" role="tab" aria-selected={mode === "draw"} onClick={() => setMode("draw")} className={`rounded-md border px-3 py-2 text-sm ${mode === "draw" ? "border-blue-700 bg-blue-50 text-blue-900" : "border-slate-300"}`}>Draw signature</button>
              <button type="button" role="tab" aria-selected={mode === "type"} onClick={() => setMode("type")} className={`rounded-md border px-3 py-2 text-sm ${mode === "type" ? "border-blue-700 bg-blue-50 text-blue-900" : "border-slate-300"}`}>Type name</button>
            </div>}
            {mode === "draw" ? <div className="overflow-hidden rounded-lg border border-slate-300 bg-white">
              <SignatureCanvas
                key={`${fieldId}-draw`}
                ref={signatureRef}
                penColor="#00102b"
                minWidth={2}
                maxWidth={4.5}
                velocityFilterWeight={0.75}
                backgroundColor="rgba(255,255,255,0)"
                canvasProps={{ className: "h-56 w-full touch-none", "aria-label": "Draw signature here" }}
              />
            </div> : <input autoFocus type="text" value={typedName} onChange={(event) => setTypedName(event.target.value)} placeholder="Type full name" className="h-14 w-full rounded-lg border border-slate-300 px-4 text-lg outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-100" />}
            <div className="mt-4 flex justify-between gap-3">
              <button type="button" onClick={() => mode === "draw" ? signatureRef.current?.clear() : setTypedName("")} className="rounded-md border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50">Clear</button>
              <div className="flex gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-md border border-slate-300 px-4 py-2 text-sm hover:bg-slate-50">Cancel</button><button type="button" onClick={() => {
                if (mode === "draw") {
                  onChange?.(fieldId, signatureRef.current && !signatureRef.current.isEmpty() ? cropSignatureCanvas(signatureRef.current.getCanvas()) : "");
                } else onChange?.(fieldId, typedName.trim());
                setOpen(false);
              }} className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700">Save</button></div>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}

export function DocumentPagePreview({
  bytes,
  page,
  fields,
  onFieldClick,
  interactive = false,
  values = {},
  tables = [],
  tableValues = {},
  onValueChange,
  onTableValueChange,
  onFieldBoxChange,
  onFieldBoxEditStart,
  pageIndex = 0,
  pageCount = 1,
  onPageChange,
  toolbarAction,
}: {
  bytes: Uint8Array | null;
  page: DocumentPage;
  fields: DocumentField[];
  onFieldClick?: (fieldId: string) => void;
  interactive?: boolean;
  values?: Record<string, unknown>;
  tables?: DocumentTable[];
  tableValues?: Record<string, Array<Record<string, unknown>>>;
  onValueChange?: (fieldId: string, value: unknown) => void;
  onTableValueChange?: (tableId: string, rowIndex: number, columnId: string, value: unknown) => void;
  onFieldBoxChange?: (fieldId: string, box: NormalizedBox, optionId?: string) => void;
  onFieldBoxEditStart?: () => void;
  pageIndex?: number;
  pageCount?: number;
  onPageChange?: (index: number) => void;
  toolbarAction?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [renderWidth, setRenderWidth] = useState(0);
  const [showFieldHints, setShowFieldHints] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [tapHint, setTapHint] = useState<{ target: FieldHintTarget; fromX: number; fromY: number } | null>(null);
  const hintTargets = useMemo<FieldHintTarget[]>(() => [
    ...fields.filter((field) => field.page === page.page).flatMap((field) => field.type === "choice" && field.options?.length
      ? field.options.map((option) => ({ label: `${field.label}: ${option.label}`, box: option.box }))
      : [{ label: field.label, box: field.box }]),
    ...tables.filter((table) => table.page === page.page).flatMap((table) => {
      const rowHeight = (table.box[3] - table.box[1]) / Math.max(1, table.rows);
      return Array.from({ length: table.rows }, (_, rowIndex) => table.columns.map((column) => ({
        label: `${table.label}, row ${rowIndex + 1}, ${column.label}`,
        box: [column.x[0], table.box[1] + rowIndex * rowHeight, column.x[1], table.box[1] + (rowIndex + 1) * rowHeight] as NormalizedBox,
      }))).flat();
    }),
  ], [fields, page.page, tables]);
  const hintHighlightBoxes = useMemo<FieldHintTarget[]>(() => [
    ...fields.filter((field) => field.page === page.page).flatMap((field) => field.type === "choice" && field.options?.length
      ? field.options.map((option) => ({ label: `${field.label}: ${option.label}`, box: option.box }))
      : [{ label: field.label, box: field.box }]),
    ...tables.filter((table) => table.page === page.page).map((table) => ({ label: table.label, box: table.box })),
  ], [fields, page.page, tables]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const width = Math.round(container.getBoundingClientRect().width);
      setRenderWidth((current) => current === width ? current : width);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [zoom, page.page]);

  useEffect(() => {
    if (!tapHint) return;
    const timeout = window.setTimeout(() => setTapHint(null), 8000);
    return () => window.clearTimeout(timeout);
  }, [tapHint]);

  function handleUnmappedTap(event: MouseEvent<HTMLDivElement>) {
    if (!interactive || !hintTargets.length) return;
    const element = event.target as HTMLElement;
    if (element.closest("button, input, textarea, select, [data-field-hint-ui]")) {
      setTapHint(null);
      return;
    }
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    const fromX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const fromY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const target = [...hintTargets].sort((a, b) => distanceToBox(fromX, fromY, a.box) - distanceToBox(fromX, fromY, b.box))[0];
    if (target) setTapHint({ target, fromX, fromY });
  }

  useEffect(() => {
    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    let renderTask: RenderTask | null = null;

    async function render() {
      if (!bytes || !canvasRef.current) return;
      setError("");
      try {
        const pdfjsModuleUrl = new URL("/pdf.mjs", window.location.href).href;
        const pdfjs = await import(/* webpackIgnore: true */ pdfjsModuleUrl) as typeof import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        loadingTask = pdfjs.getDocument({ data: bytes.slice() });
        const document = await loadingTask.promise;
        if (cancelled) return;
        const pdfPage = await document.getPage(page.page);
        const cssWidth = renderWidth || containerRef.current?.clientWidth || 1100;
        const renderScale = Math.min(4.5, Math.max(1.5, (cssWidth * (window.devicePixelRatio || 1)) / page.widthPt));
        const viewport = pdfPage.getViewport({ scale: renderScale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare the PDF preview.");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const task = pdfPage.render({ canvas, canvasContext: context, viewport });
        renderTask = task;
        await task.promise;
        await document.destroy();
      } catch (reason) {
        if (!cancelled && !(reason instanceof Error && reason.name === "RenderingCancelledException")) {
          setError(reason instanceof Error ? reason.message : "Could not render the PDF preview.");
        }
      }
    }

    void render();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      void loadingTask?.destroy();
    };
  }, [bytes, page.page, page.widthPt, page.heightPt, renderWidth, zoom]);

  return (
    <div className="relative w-full min-w-0">
      <div className="mb-2 flex min-h-9 flex-wrap items-center justify-between gap-2" aria-label="Document controls">
        {pageCount > 1 && <div className="flex items-center gap-1 text-xs">
          <button type="button" disabled={pageIndex === 0} onClick={() => onPageChange?.(pageIndex - 1)} className="h-8 rounded border border-foreground/20 px-2 disabled:opacity-40" aria-label="Previous page">‹</button>
          <span className="min-w-14 text-center tabular-nums">{pageIndex + 1} / {pageCount}</span>
          <button type="button" disabled={pageIndex >= pageCount - 1} onClick={() => onPageChange?.(pageIndex + 1)} className="h-8 rounded border border-foreground/20 px-2 disabled:opacity-40" aria-label="Next page">›</button>
        </div>}
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => setZoom((value) => Math.max(1, Math.round((value - 0.25) * 100) / 100))} disabled={zoom <= 1} className="h-8 min-w-8 rounded border border-foreground/20 px-2 text-sm disabled:opacity-40" aria-label="Zoom out">−</button>
          <button type="button" onClick={() => setZoom(1)} className="h-8 rounded border border-foreground/20 px-1.5 text-xs tabular-nums sm:px-2">{zoom === 1 ? <><span className="sm:hidden">Fit</span><span className="hidden sm:inline">Fit width</span></> : `${Math.round(zoom * 100)}%`}</button>
          <button type="button" onClick={() => setZoom((value) => Math.min(2.5, Math.round((value + 0.25) * 100) / 100))} disabled={zoom >= 2.5} className="h-8 min-w-8 rounded border border-foreground/20 px-2 text-sm disabled:opacity-40" aria-label="Zoom in">+</button>
          {interactive && <button type="button" data-field-hint-ui onClick={() => { setShowFieldHints((value) => !value); setTapHint(null); }} aria-pressed={showFieldHints} aria-label={showFieldHints ? "Hide field hints" : "Show field hints"} className={`h-8 rounded border px-1.5 text-xs sm:px-2 ${showFieldHints ? "border-blue-700 bg-blue-50 text-blue-900" : "border-foreground/20"}`}><span className="sm:hidden">{showFieldHints ? "Hide" : "Hints"}</span><span className="hidden sm:inline">{showFieldHints ? "Hide hints" : "Field hints"}</span></button>}
          {interactive && <button type="button" data-field-hint-ui onClick={() => setShowHelp((value) => !value)} aria-expanded={showHelp} className="h-8 rounded border border-foreground/20 px-2 text-xs">Help</button>}
          {toolbarAction}
        </div>
      </div>
      {interactive && showHelp && <div role="dialog" aria-label="Form tips" className="absolute right-0 top-10 z-50 w-[min(340px,calc(100vw-32px))] rounded-xl border border-foreground/15 bg-background p-4 text-sm shadow-xl">
        <div className="mb-2 flex items-center justify-between gap-3"><h2 className="font-semibold">Tips for filling this form</h2><button type="button" data-field-hint-ui onClick={() => setShowHelp(false)} aria-label="Close form tips" className="rounded px-2 py-1 text-lg leading-none hover:bg-foreground/5">×</button></div>
        <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-foreground/75">
          <li>Press Field hints to glow editable areas blue, then tap a highlighted field or cell to enter data.</li>
          <li>Some spaces are small. Use short entries instead of long sentences.</li>
          <li>Tap a signature field to draw a signature or type a name when offered.</li>
          <li>Tap a checkbox to choose a check mark or cross.</li>
          <li>Use the zoom controls and scroll the page to reach details.</li>
        </ul>
      </div>}
      <div role="region" aria-label="Scrollable document preview" tabIndex={0} className="h-[min(78dvh,900px)] min-h-[min(48dvh,520px)] w-full overflow-auto overscroll-contain rounded border border-foreground/15 bg-slate-100" style={{ WebkitOverflowScrolling: "touch" }}>
      <div
        ref={containerRef}
        onClick={handleUnmappedTap}
        className="relative mx-auto overflow-hidden rounded border border-foreground/20 bg-white shadow-sm"
        style={{ width: `${zoom * 100}%`, maxWidth: `${zoom * 1100}px`, aspectRatio: `${page.widthPt} / ${page.heightPt}` }}
      >
      <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full" aria-label={`PDF page ${page.page}`} />
      {interactive && fields.filter((field) => field.page === page.page).flatMap((field) => {
        const boxes = field.type === "checkbox"
          ? [field.box]
          : field.type === "choice"
            ? field.options?.map((option) => option.box).filter((box) => box[2] - box[0] <= 0.045 && box[3] - box[1] <= 0.045) ?? []
            : [];
        return boxes.map((box, index) => <div key={`printed-checkbox-mask-${field.id}-${index}`} aria-hidden="true" className="pointer-events-none absolute bg-white" style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }} />);
      })}
      {interactive && tables.filter((table) => table.page === page.page && table.columns.some((column) => column.type === "checkbox")).flatMap((table) => {
        const rowHeight = (table.box[3] - table.box[1]) / Math.max(1, table.rows);
        return Array.from({ length: table.rows }, (_, rowIndex) => table.columns.filter((column) => column.type === "checkbox").map((column) => {
          const cellWidth = column.x[1] - column.x[0];
          const patchWidth = Math.min(cellWidth * 0.4, rowHeight * 0.48);
          const patchHeight = Math.min(rowHeight * 0.52, cellWidth * 0.4);
          const centerX = (column.x[0] + column.x[1]) / 2;
          const centerY = table.box[1] + (rowIndex + 0.5) * rowHeight;
          return <div key={`printed-table-checkbox-mask-${table.id}-${rowIndex}-${column.id}`} aria-hidden="true" className="pointer-events-none absolute bg-white" style={{ left: `${(centerX - patchWidth / 2) * 100}%`, top: `${(centerY - patchHeight / 2) * 100}%`, width: `${patchWidth * 100}%`, height: `${patchHeight * 100}%` }} />;
        }));
      })}
      {fields.map((field, index) => field.page !== page.page ? null : field.type === "choice" && field.options?.length ? (
        field.options.map((option) => {
          const selected = values[field.id];
          const optionMark = selectedOptionMark(selected, option.id);
          const checked = optionMark !== false;
          const tinyCheckbox = option.box[2] - option.box[0] <= 0.045 && option.box[3] - option.box[1] <= 0.045;
          return interactive && (field.multiple || tinyCheckbox) ? (
            <CheckboxMarkControl
              key={option.id}
              label={`${field.label}: ${option.label}`}
              value={optionMark}
              onChange={(mark) => onValueChange?.(field.id, updateSelectedOptionMark(selected, option.id, mark, field.multiple === true))}
              style={{ left: `${option.box[0] * 100}%`, top: `${option.box[1] * 100}%`, width: `${(option.box[2] - option.box[0]) * 100}%`, height: `${(option.box[3] - option.box[1]) * 100}%`, fontSize: previewFontSize(3, 18, zoom) }}
              showTarget
            />
          ) : interactive ? (
            <input
              key={option.id}
              type={field.multiple ? "checkbox" : "radio"}
              name={field.id}
              aria-label={`${field.label}: ${option.label}`}
              checked={checked}
              onChange={() => onValueChange?.(field.id, field.multiple
                ? checked ? (selected as unknown[]).filter((id) => id !== option.id) : [...(Array.isArray(selected) ? selected : []), option.id]
                : option.id)}
              className="absolute m-0 h-full w-full cursor-pointer accent-blue-700"
              style={{ left: `${option.box[0] * 100}%`, top: `${option.box[1] * 100}%`, width: `${(option.box[2] - option.box[0]) * 100}%`, height: `${(option.box[3] - option.box[1]) * 100}%` }}
            />
          ) : onFieldBoxChange ? (
            <ReviewFieldBox key={option.id} id={field.id} label={`${field.label}: ${option.label}`} box={option.box} index={index} containerRef={containerRef} onClick={onFieldClick} onBoxChange={(id, box) => onFieldBoxChange(id, box, option.id)} onEditStart={onFieldBoxEditStart} />
          ) : (
            <button key={option.id} type="button" onClick={() => onFieldClick?.(field.id)} title={`${field.label}: ${option.label}`} className="absolute border border-amber-600/90 bg-yellow-300/30 text-[8px] text-amber-950 hover:bg-yellow-300/60" style={{ left: `${option.box[0] * 100}%`, top: `${option.box[1] * 100}%`, width: `${(option.box[2] - option.box[0]) * 100}%`, height: `${(option.box[3] - option.box[1]) * 100}%` }}>{option.label}</button>
          );
        })
      ) : interactive ? (
        field.type === "checkbox" ? (
          <CheckboxMarkControl key={field.id} label={field.label} value={values[field.id]} onChange={(value) => onValueChange?.(field.id, value)} style={{ left: `${field.box[0] * 100}%`, top: `${field.box[1] * 100}%`, width: `${(field.box[2] - field.box[0]) * 100}%`, height: `${(field.box[3] - field.box[1]) * 100}%`, fontSize: previewFontSize(3, 18, zoom) }} showTarget />
        ) : field.type === "photo" ? (
          <input key={field.id} type="file" accept="image/*" aria-label={field.label} onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void compressPhotoEvidence(file).then((value) => onValueChange?.(field.id, value));
          }} className="absolute m-0 h-full w-full cursor-pointer border border-dashed border-blue-500/50 bg-transparent text-[8px]" style={{ left: `${field.box[0] * 100}%`, top: `${field.box[1] * 100}%`, width: `${(field.box[2] - field.box[0]) * 100}%`, height: `${(field.box[3] - field.box[1]) * 100}%` }} />
        ) : field.type === "signature" || field.type === "signatureOrText" ? (
          <SignatureFieldOverlay key={field.id} fieldId={field.id} label={field.label} box={field.box} value={values[field.id]} onChange={onValueChange} allowText={field.type === "signatureOrText"} fontSize={previewFontSize(1.5, 11, zoom)} />
        ) : field.type === "yesno" ? (
          <select key={field.id} aria-label={field.label} value={String(values[field.id] ?? "")} onChange={(event) => onValueChange?.(field.id, event.target.value)} className="absolute m-0 min-w-0 border-b border-blue-500/50 bg-transparent px-1 text-blue-900 outline-none focus:border-blue-700 focus:ring-1 focus:ring-blue-500/50" style={{ left: `${field.box[0] * 100}%`, top: `${field.box[1] * 100}%`, width: `${(field.box[2] - field.box[0]) * 100}%`, height: `${(field.box[3] - field.box[1]) * 100}%`, fontSize: previewFontSize(1.6, 12, zoom) }}><option value="">Choose</option><option value="Yes">Yes</option><option value="No">No</option></select>
        ) : field.type === "textarea" ? (
          <textarea key={field.id} aria-label={field.label} value={typeof values[field.id] === "string" ? values[field.id] as string : ""} onChange={(event) => onValueChange?.(field.id, event.target.value)} className="absolute m-0 min-w-0 resize-none border-b border-blue-500/50 bg-transparent px-1 text-blue-900 outline-none focus:border-blue-700 focus:bg-transparent focus:ring-1 focus:ring-blue-500/50" style={{ left: `${field.box[0] * 100}%`, top: `${field.box[1] * 100}%`, width: `${(field.box[2] - field.box[0]) * 100}%`, height: `${(field.box[3] - field.box[1]) * 100}%`, fontSize: previewFontSize(1.6, 12, zoom) }} />
        ) : (
          <input key={field.id} type={field.type === "temp" ? "number" : field.type} aria-label={field.label} value={typeof values[field.id] === "string" || typeof values[field.id] === "number" ? String(values[field.id]) : ""} onChange={(event) => onValueChange?.(field.id, event.target.value)} className="absolute m-0 min-w-0 border-b border-blue-500/50 bg-transparent px-1 text-blue-900 outline-none focus:border-blue-700 focus:bg-transparent focus:ring-1 focus:ring-blue-500/50" style={{ left: `${field.box[0] * 100}%`, top: `${field.box[1] * 100}%`, width: `${(field.box[2] - field.box[0]) * 100}%`, height: `${(field.box[3] - field.box[1]) * 100}%`, fontSize: previewFontSize(1.6, 12, zoom) }} />
        )
      ) : (
        <ReviewFieldBox key={field.id} id={field.id} label={field.label} box={field.box} index={index} containerRef={containerRef} onClick={onFieldClick} onBoxChange={onFieldBoxChange ? (id, box) => onFieldBoxChange(id, box) : undefined} onEditStart={onFieldBoxEditStart} />
      ))}
      {tables.filter((table) => table.page === page.page).map((table) => {
        const rows = Array.isArray(tableValues[table.id]) ? tableValues[table.id] : [];
        const rowCount = Math.max(table.rows, rows.length);
        return Array.from({ length: rowCount }, (_, rowIndex) => table.columns.map((column) => {
          const tableX0 = table.box[0];
          const tableWidth = Math.max(0.001, table.box[2] - tableX0);
          const rowHeight = (table.box[3] - table.box[1]) / Math.max(1, table.rows);
          const left = table.box[0] + (column.x[0] - tableX0);
          const width = Math.max(0.01, column.x[1] - column.x[0]);
          const value = rows[rowIndex]?.[column.id];
          const onChange = (next: unknown) => onTableValueChange?.(table.id, rowIndex, column.id, next);
          const cellBox: NormalizedBox = [left, table.box[1] + rowIndex * rowHeight, left + width, table.box[1] + (rowIndex + 1) * rowHeight];
          return column.type === "checkbox" ? (
            <CheckboxMarkControl key={`${table.id}_${rowIndex}_${column.id}`} label={`${table.label}, row ${rowIndex + 1}, ${column.label}`} value={value} onChange={onChange} style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${width * 100}%`, height: `${rowHeight * 100}%`, fontSize: previewFontSize(2, 14, zoom) }} />
          ) : column.type === "yesno" ? (
            <select key={`${table.id}_${rowIndex}_${column.id}`} aria-label={`${table.label}, row ${rowIndex + 1}, ${column.label}`} value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} className="absolute m-0 min-w-0 border-b border-blue-500/50 bg-transparent px-1 text-blue-900 focus:border-blue-700 focus:ring-1 focus:ring-blue-500/50" style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${width * 100}%`, height: `${rowHeight * 100}%`, fontSize: previewFontSize(1.3, 10, zoom) }}><option value="">Choose</option><option value="Yes">Yes</option><option value="No">No</option></select>
          ) : column.type === "signature" || column.type === "signatureOrText" ? interactive ? (
            <SignatureFieldOverlay key={`${table.id}_${rowIndex}_${column.id}`} fieldId={`${table.id}_${rowIndex}_${column.id}`} label={`${table.label}, row ${rowIndex + 1}, ${column.label}`} box={cellBox} value={value} onChange={(_, next) => onChange(next)} allowText={column.type === "signatureOrText"} fontSize={previewFontSize(1.5, 11, zoom)} />
          ) : (
            <button key={`${table.id}_${rowIndex}_${column.id}`} type="button" onClick={() => onFieldClick?.(table.id)} title={`${table.label}: ${column.label}`} className="absolute border border-amber-600/50 bg-yellow-300/20" style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${width * 100}%`, height: `${rowHeight * 100}%` }} />
          ) : column.type === "textarea" ? (
            <textarea key={`${table.id}_${rowIndex}_${column.id}`} aria-label={`${table.label}, row ${rowIndex + 1}, ${column.label}`} value={typeof value === "string" ? value : ""} onChange={(event) => onChange(event.target.value)} className="absolute m-0 min-w-0 resize-none border-b border-blue-500/50 bg-transparent px-1 text-blue-900 focus:border-blue-700 focus:bg-transparent focus:ring-1 focus:ring-blue-500/50" style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${width * 100}%`, height: `${rowHeight * 100}%`, fontSize: previewFontSize(1.3, 10, zoom) }} />
          ) : interactive ? (
            <input key={`${table.id}_${rowIndex}_${column.id}`} type={column.type === "temp" ? "number" : column.type} aria-label={`${table.label}, row ${rowIndex + 1}, ${column.label}`} value={typeof value === "string" || typeof value === "number" ? String(value) : ""} onChange={(event) => onChange(event.target.value)} className="absolute m-0 min-w-0 border-b border-blue-500/50 bg-transparent px-1 text-blue-900 outline-none focus:border-blue-700 focus:bg-transparent focus:ring-1 focus:ring-blue-500/50" style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${Math.min(width, 1 - left) * 100}%`, height: `${rowHeight * 100}%`, fontSize: previewFontSize(1.3, 10, zoom) }} />
          ) : (
            <button key={`${table.id}_${rowIndex}_${column.id}`} type="button" onClick={() => onFieldClick?.(table.id)} title={`${table.label}: ${column.label}`} className="absolute border border-amber-600/50 bg-yellow-300/20" style={{ left: `${left * 100}%`, top: `${(table.box[1] + rowIndex * rowHeight) * 100}%`, width: `${Math.min(width, 1 - left) * 100}%`, height: `${rowHeight * 100}%` }} />
          );
        }));
      })}
      {interactive && showFieldHints && hintHighlightBoxes.map((target, index) => <div key={`field-hint-${index}`} aria-hidden="true" className="pointer-events-none absolute z-20 animate-pulse border-2 border-sky-500/90 shadow-[0_0_8px_rgba(14,165,233,0.7)]" style={{ left: `${target.box[0] * 100}%`, top: `${target.box[1] * 100}%`, width: `${(target.box[2] - target.box[0]) * 100}%`, height: `${(target.box[3] - target.box[1]) * 100}%` }} />)}
      {interactive && tapHint && <>
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 z-30 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
          <line x1={tapHint.fromX * 100} y1={tapHint.fromY * 100} x2={((tapHint.target.box[0] + tapHint.target.box[2]) / 2) * 100} y2={((tapHint.target.box[1] + tapHint.target.box[3]) / 2) * 100} stroke="#0284c7" strokeWidth="0.45" strokeDasharray="1.2 0.8" />
          <circle cx={((tapHint.target.box[0] + tapHint.target.box[2]) / 2) * 100} cy={((tapHint.target.box[1] + tapHint.target.box[3]) / 2) * 100} r="0.8" fill="#0284c7" />
        </svg>
        <div data-field-hint-ui className="absolute z-40 flex max-w-[min(240px,70%)] items-start gap-2 rounded-md bg-slate-900 px-3 py-2 text-xs text-white shadow-lg" style={{ left: `${Math.min(72, Math.max(1, tapHint.target.box[0] * 100))}%`, top: `${Math.max(1, tapHint.target.box[1] * 100 - 1)}%`, transform: "translateY(-100%)" }}>
          <span>Try this field: <strong>{tapHint.target.label}</strong></span>
          <button type="button" data-field-hint-ui aria-label="Dismiss field hint" className="-mr-1 -mt-1 px-1 text-base leading-none text-white/80 hover:text-white" onClick={(event) => { event.stopPropagation(); setTapHint(null); }}>×</button>
        </div>
        <div aria-hidden="true" className="pointer-events-none absolute z-30 animate-pulse border-2 border-sky-500 bg-sky-300/10 shadow-[0_0_12px_rgba(14,165,233,0.9)]" style={{ left: `${tapHint.target.box[0] * 100}%`, top: `${tapHint.target.box[1] * 100}%`, width: `${(tapHint.target.box[2] - tapHint.target.box[0]) * 100}%`, height: `${(tapHint.target.box[3] - tapHint.target.box[1]) * 100}%` }} />
      </>}
      {error && <div className="absolute inset-x-0 bottom-0 bg-red-50 px-3 py-2 text-xs text-red-800">{error}</div>}
      </div>
      </div>
    </div>
  );
}
