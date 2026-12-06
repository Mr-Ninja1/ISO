"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SignatureCanvas from "react-signature-canvas";
import { SIGNATURE_CANVAS_PEN } from "@/lib/signatureCanvasProps";
import {
  type Control,
  type FieldErrors,
  type UseFormRegister,
  type UseFormSetValue,
  type UseFormWatch,
  useFieldArray,
} from "react-hook-form";
import { Loader2, Plus, Trash2 } from "lucide-react";
import type { FormStyle, GridSection, SimpleFieldDef } from "@/types/forms";
import { buildGridLayout, buildGridRowDefaults, clampGridRowCount, MAX_GRID_ROWS } from "@/lib/gridLayout";
import {
  CHECKBOX_COLUMN_WIDTH_PX,
  clampColumnWidthPx,
  isStaticColumn,
} from "@/lib/formFieldConstants";

type FormValues = Record<string, unknown>;

function TableCheckboxMark({ value, onChange }: { value: unknown; onChange: (value: "check" | "cross" | false) => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const mark = value === "cross" ? "×" : value === true || value === "check" || value === "true" || value === "on" ? "✓" : "";

  useEffect(() => {
    if (!menu) return;
    const close = (event: globalThis.PointerEvent) => {
      if (!buttonRef.current?.contains(event.target as Node) && !(event.target as Element)?.closest?.("[data-grid-checkbox-menu]")) setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);

  function openMenu() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) setMenu({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 148)), top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 124)) });
  }

  return <>
    <button ref={buttonRef} type="button" aria-label={`Checkbox ${mark ? "marked" : "empty"}; choose check mark or cross`} title="Choose check mark or cross" onClick={openMenu} className="flex h-7 w-full items-center justify-center border-0 bg-transparent p-0 text-base font-bold leading-none text-blue-900 hover:bg-blue-500/5">{mark}</button>
    {menu && typeof document !== "undefined" ? createPortal(
      <div data-grid-checkbox-menu className="fixed z-[10000] flex min-w-36 flex-col rounded-md border border-slate-300 bg-white p-1 text-sm text-slate-900 shadow-xl" style={{ left: menu.left, top: menu.top }}>
        <button type="button" className="rounded px-3 py-2 text-left hover:bg-slate-100" onClick={() => { onChange("check"); setMenu(null); }}>✓ Check mark</button>
        <button type="button" className="rounded px-3 py-2 text-left hover:bg-slate-100" onClick={() => { onChange("cross"); setMenu(null); }}>× Cross</button>
        {mark && <button type="button" className="rounded px-3 py-2 text-left text-slate-600 hover:bg-slate-100" onClick={() => { onChange(false); setMenu(null); }}>Clear mark</button>}
      </div>, document.body,
    ) : null}
  </>;
}

function SignatureModal({
  open,
  title,
  initial,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  initial: string;
  onClose: () => void;
  onSave: (dataUrl: string) => void;
}) {
  const [canvas, setCanvas] = useState<SignatureCanvas | null>(null);

  useEffect(() => {
    if (!open) return;
    if (!canvas) return;

    canvas.clear();
    if (initial) {
      try {
        canvas.fromDataURL(initial);
      } catch {
        // ignore
      }
    }
  }, [open, canvas, initial]);

  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-foreground/20" onClick={onClose} />
      <div className="relative w-full max-w-lg overflow-hidden rounded-lg border border-foreground/20 bg-background shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-foreground/10 px-4 py-3">
          <div className="text-sm font-semibold">{title}</div>
          <button
            type="button"
            className="rounded-md border border-foreground/20 px-3 py-1 text-sm"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className="p-3">
          <div className="rounded-md border border-foreground/20 bg-background">
            <SignatureCanvas
              ref={(ref) => setCanvas(ref)}
              {...SIGNATURE_CANVAS_PEN}
              canvasProps={{
                className: "h-56 w-full",
                style: { touchAction: "none" },
              }}
            />
          </div>
          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              className="h-10 rounded-md border border-foreground/20 px-4 text-sm"
              onClick={() => canvas?.clear()}
            >
              Clear
            </button>
            <button
              type="button"
              className="h-10 rounded-md bg-foreground px-4 text-sm text-background"
              onClick={() => {
                const dataUrl = canvas?.toDataURL("image/png") || "";
                onSave(dataUrl);
                onClose();
              }}
            >
              Save Signature
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function GridField({
  grid,
  formStyle = "default",
  name,
  control,
  register,
  errors,
  loading,
  setValue,
  watch,
}: {
  grid: GridSection;
  formStyle?: FormStyle;
  name: string;
  control: Control<FormValues>;
  register: UseFormRegister<FormValues>;
  errors: FieldErrors<FormValues>;
  loading?: boolean;
  setValue: UseFormSetValue<FormValues>;
  watch: UseFormWatch<FormValues>;
}) {
  const { replace, fields, append, remove } = useFieldArray({
    control: control as any,
    name: name as any,
  });

  const fixedRows = typeof grid.rows === "number" ? clampGridRowCount(grid.rows) : null;
  const layoutRowCount = Math.max(fields.length, fixedRows ?? 0, 1);
  const layout = useMemo(() => buildGridLayout(grid, layoutRowCount), [grid, layoutRowCount]);
  const emptyRow = useMemo(() => buildGridRowDefaults(grid, 0, layoutRowCount), [grid, layoutRowCount]);

  useEffect(() => {
    if (grid.rows === "dynamic") {
      if (fields.length === 0) {
        const seedCount = Array.isArray(grid.seedRows) ? clampGridRowCount(grid.seedRows.length) : 0;
        if (seedCount > 0) {
          replace(
            Array.from({ length: seedCount }, (_, idx) =>
              buildGridRowDefaults(grid, idx, seedCount),
            ),
          );
        } else {
          append({ ...emptyRow });
        }
      }
      return;
    }

    if (fixedRows == null) return;
    if (fields.length === fixedRows) return;

    replace(Array.from({ length: fixedRows }, (_, idx) => buildGridRowDefaults(grid, idx, fixedRows)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid.rows, fixedRows, fields.length, grid.seedRows]);

  const [sig, setSig] = useState<{ rowIndex: number; colId: string } | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);

  const rowHeightPx = formStyle === "compact" ? 44 : 48;
  const overscanRows = 8;
  const renderWindowRows = Math.max(1, Math.ceil(viewportHeight / rowHeightPx) + overscanRows * 2);
  const hasMergedCells = useMemo(
    () => layout.rows.some((row) => row.some((cell) => !!cell && cell.kind === "cell" && (cell.rowSpan > 1 || cell.colSpan > 1))),
    [layout]
  );
  const shouldVirtualize = fields.length > 40;
  let startRow = shouldVirtualize ? Math.max(0, Math.floor(scrollTop / rowHeightPx) - overscanRows) : 0;
  let endRow = shouldVirtualize ? Math.min(fields.length, startRow + renderWindowRows) : fields.length;

  // Keep merged-cell origins and their full row spans inside the rendered window.
  // This allows long merged tables to virtualize without dropping cells at a window edge.
  if (shouldVirtualize && hasMergedCells) {
    let startChanged = true;
    while (startChanged) {
      startChanged = false;
      for (let rowIndex = 0; rowIndex < startRow; rowIndex += 1) {
        const crossesWindow = layout.rows[rowIndex]?.some(
          (cell) => cell.kind === "cell" && cell.rowSpan > 1 && rowIndex + cell.rowSpan > startRow
        );
        if (crossesWindow) {
          startRow = rowIndex;
          startChanged = true;
          break;
        }
      }
    }

    let endChanged = true;
    while (endChanged) {
      endChanged = false;
      for (let rowIndex = startRow; rowIndex < endRow; rowIndex += 1) {
        for (const cell of layout.rows[rowIndex] ?? []) {
          if (cell.kind !== "cell" || cell.rowSpan <= 1) continue;
          const spanEnd = Math.min(fields.length, rowIndex + cell.rowSpan);
          if (spanEnd > endRow) {
            endRow = spanEnd;
            endChanged = true;
          }
        }
      }
    }
  }
  const visibleRows = shouldVirtualize ? fields.slice(startRow, endRow) : fields;
  const leadingSpacerHeight = shouldVirtualize ? startRow * rowHeightPx : 0;
  const trailingSpacerHeight = shouldVirtualize ? Math.max(0, (fields.length - endRow) * rowHeightPx) : 0;
  const tableColumnCount = 1 + layout.columns.length + (grid.rows === "dynamic" ? 1 : 0);

  function renderCell(col: SimpleFieldDef, rowIndex: number) {
    const cellName = `${name}.${rowIndex}.${col.id}`;
    const errorMessage =
      (errors as any)?.[name]?.[rowIndex]?.[col.id]?.message as string | undefined;

    const cellHeight = formStyle === "compact" ? "h-9" : "h-10";
    const cellInputClass = `${cellHeight} w-full min-w-0 bg-transparent px-2 text-sm outline-none`;
    const cellSelectClass = `${cellHeight} w-full min-w-0 bg-transparent px-2 text-sm outline-none`;

    // Template-owned prepared text: edits sync to schema.seedRows (not ephemeral draft-only answers).
    if (isStaticColumn(col)) {
      return (
        <div>
          <input
            type="text"
            className={`${cellHeight} w-full min-w-0 rounded-sm border border-amber-200/80 bg-amber-50/50 px-2 text-sm outline-none focus:border-amber-400`}
            placeholder="Prepared text (saved on form)"
            title="Prepared text stays on this form template for every device"
            {...register(cellName as any)}
          />
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "temp") {
      const unit = (col as any)?.unit === "F" ? "°F" : "°C";
      const current = watch(cellName as any) as unknown;
      const numeric = typeof current === "number" ? current : Number(current);
      const alertBelow = (col as any)?.alertBelow;
      const alertAbove = (col as any)?.alertAbove;
      const isBelow = typeof alertBelow === "number" && Number.isFinite(numeric) && numeric < alertBelow;
      const isAbove = typeof alertAbove === "number" && Number.isFinite(numeric) && numeric > alertAbove;
      const hasAlert = isBelow || isAbove;
      return (
        <div className="relative">
          <input
            type="number"
            inputMode="decimal"
            step="0.1"
            className={
              cellInputClass +
              (hasAlert ? " border border-red-700 bg-red-50" : " border border-transparent")
            }
            {...register(cellName as any)}
          />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-foreground/60">
            {unit}
          </span>
          {hasAlert ? (
            <div className="mt-1 text-xs text-red-700">Out of limit</div>
          ) : null}
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "checkbox") {
      return (
        <TableCheckboxMark
          value={watch(cellName as any)}
          onChange={(value) => setValue(cellName as any, value, { shouldDirty: true, shouldTouch: true, shouldValidate: true })}
        />
      );
    }

    if (col.type === "yesno") {
      return (
        <div>
          <select
            className={cellSelectClass + " border border-transparent"}
            {...register(cellName as any)}
          >
            <option value="">Select</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "time") {
      return (
        <div>
          <input
            type="time"
            className={cellInputClass + " border border-transparent"}
            {...register(cellName as any)}
          />
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "date") {
      return (
        <div>
          <input
            type="date"
            className={cellInputClass + " border border-transparent"}
            {...register(cellName as any)}
          />
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "number") {
      return (
        <div>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            className={cellInputClass + " border border-transparent"}
            {...register(cellName as any)}
          />
          {errorMessage ? (
            <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
          ) : null}
        </div>
      );
    }

    if (col.type === "signature") {
      const current = (watch(cellName as any) as string) || "";
      return (
        <div className="grid-signature-cell mx-auto w-full max-w-[11rem]">
          <button
            type="button"
            className={
              "h-10 w-full min-w-0 truncate rounded-md border border-foreground/20 px-3 text-left text-sm " +
              (current ? "bg-foreground/5" : "bg-background text-foreground/70")
            }
            onClick={() => setSig({ rowIndex, colId: col.id })}
          >
            {current ? "Signed" : "Tap to sign"}
          </button>
        </div>
      );
    }

    // text
    return (
      <div>
        <input
          type="text"
          className={cellInputClass + " border border-transparent"}
          {...register(cellName as any)}
        />
        {errorMessage ? (
          <div className="mt-1 text-xs text-red-700">{errorMessage}</div>
        ) : null}
      </div>
    );
  }

  const tableHeaderClass = formStyle === "report" ? "bg-foreground/[0.06]" : "bg-foreground/[0.03]";
  const tableWrapClass = formStyle === "compact" ? "mt-3" : "mt-4";
  const sectionPadClass = formStyle === "compact" ? "p-3" : "p-4";

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return;

    const updateMetrics = () => {
      setScrollTop(el.scrollTop);
      setViewportHeight(el.clientHeight || 560);
    };

    updateMetrics();
    el.addEventListener("scroll", updateMetrics, { passive: true });
    window.addEventListener("resize", updateMetrics);
    return () => {
      el.removeEventListener("scroll", updateMetrics);
      window.removeEventListener("resize", updateMetrics);
    };
  }, [fields.length]);

  return (
    <section className={`rounded-lg border border-foreground/20 bg-background ${sectionPadClass}`}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-foreground/70">{grid.title || "Log Sheet"}</h3>
          <p className="mt-1 text-sm text-foreground/70">
            Fill in the log. The layout is designed for audit printing.
          </p>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-foreground/70">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading...
          </div>
        ) : null}
      </div>

      <div
        ref={tableScrollRef}
        className={`${tableWrapClass} overflow-x-auto overflow-y-auto rounded-md border border-foreground/20 max-h-[70vh]`}
      >
        <table className="w-full min-w-max border-collapse text-sm">
          <thead>
            <tr>
              <th className={`sticky top-0 z-10 w-14 border-b border-foreground/20 px-3 py-2 text-left text-xs font-semibold text-foreground/70 ${tableHeaderClass}`}>
                #
              </th>
              {layout.columns.map((col) => (
                <th
                  key={col.id}
                  className={
                    `sticky top-0 z-10 whitespace-normal break-words [overflow-wrap:anywhere] border-b border-r border-foreground/20 px-3 py-2 text-left text-xs font-semibold leading-tight text-foreground/70 ${tableHeaderClass} ` +
                    (col.type === "checkbox" ? "text-center" : "")
                  }
                  style={
                    col.type === "checkbox"
                      ? {
                          width: CHECKBOX_COLUMN_WIDTH_PX,
                          minWidth: CHECKBOX_COLUMN_WIDTH_PX,
                          maxWidth: CHECKBOX_COLUMN_WIDTH_PX,
                        }
                      : col.type === "signature"
                        ? { width: 168, minWidth: 140, maxWidth: 200 }
                        : typeof (col as any).widthPx === "number" && Number.isFinite((col as any).widthPx)
                          ? {
                              width: clampColumnWidthPx((col as any).widthPx),
                              minWidth: clampColumnWidthPx((col as any).widthPx),
                              maxWidth: clampColumnWidthPx((col as any).widthPx),
                            }
                          : undefined
                  }
                >
                  {col.type === "checkbox" ? (
                    <span
                      className="mx-auto block max-h-28 overflow-hidden text-[10px] font-semibold leading-tight [writing-mode:vertical-rl] [transform:rotate(180deg)]"
                      title={col.label}
                    >
                      {col.label}
                    </span>
                  ) : (
                    col.label
                  )}
                </th>
              ))}
              {grid.rows === "dynamic" ? (
                <th className={`sticky top-0 z-10 w-12 border-b border-foreground/20 px-2 py-2 ${tableHeaderClass}`} />
              ) : null}
            </tr>
          </thead>
          <tbody>
            {leadingSpacerHeight > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={tableColumnCount} style={{ height: leadingSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            ) : null}
            {visibleRows.map((row, visibleIndex) => {
              const rowIndex = shouldVirtualize ? startRow + visibleIndex : visibleIndex;
              return (
              <tr
                key={row.id}
                className={
                  formStyle === "compact"
                    ? "bg-background"
                    : rowIndex % 2 === 0
                      ? "bg-background"
                      : "bg-foreground/[0.015]"
                }
              >
                <td className="border-b border-foreground/10 px-3 py-2 text-xs text-foreground/70">
                  {rowIndex + 1}
                </td>
                {layout.rows[rowIndex]?.map((cell, colIndex) => {
                  if (!cell || cell.kind === "covered") return null;
                  const col = cell.field;
                  return (
                    <td
                      key={`${rowIndex}-${colIndex}-${cell.mergeId || col.id}`}
                      rowSpan={cell.rowSpan}
                      colSpan={cell.colSpan}
                      className={
                        "border-b border-r border-foreground/10 px-1 py-1 align-middle " +
                        (col.type === "checkbox" ? "text-center" : "")
                      }
                      style={
                        col.type === "checkbox"
                          ? {
                              width: CHECKBOX_COLUMN_WIDTH_PX,
                              minWidth: CHECKBOX_COLUMN_WIDTH_PX,
                              maxWidth: CHECKBOX_COLUMN_WIDTH_PX,
                            }
                          : col.type === "signature"
                            ? { width: 168, minWidth: 140, maxWidth: 200 }
                            : typeof (col as any).widthPx === "number" && Number.isFinite((col as any).widthPx)
                              ? {
                                  width: clampColumnWidthPx((col as any).widthPx),
                                  minWidth: clampColumnWidthPx((col as any).widthPx),
                                  maxWidth: clampColumnWidthPx((col as any).widthPx),
                                }
                              : undefined
                      }
                    >
                      {renderCell(col, rowIndex)}
                    </td>
                  );
                })}
                {grid.rows === "dynamic" ? (
                  <td className="border-b border-foreground/10 px-2 py-2 align-top">
                    <button
                      type="button"
                      className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-foreground/20"
                      onClick={() => remove(rowIndex)}
                      aria-label="Remove row"
                      title="Remove row"
                      disabled={fields.length <= 1}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                ) : null}
              </tr>
              );
            })}
            {trailingSpacerHeight > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={tableColumnCount} style={{ height: trailingSpacerHeight, padding: 0, border: 0 }} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {grid.rows === "dynamic" ? (
        <div className="mt-3">
          <button
            type="button"
            className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-foreground/20 px-4 text-sm"
            disabled={fields.length >= MAX_GRID_ROWS}
            onClick={() => {
              if (fields.length < MAX_GRID_ROWS) {
                append(buildGridRowDefaults(grid, fields.length, fields.length + 1));
              }
            }}
          >
            <Plus className="h-4 w-4" />
            Add row
          </button>
        </div>
      ) : null}

      <SignatureModal
        open={!!sig}
        title="Signature"
        initial={
          sig
            ? (watch(`${name}.${sig.rowIndex}.${sig.colId}` as any) as unknown as string) ||
              ""
            : ""
        }
        onClose={() => setSig(null)}
        onSave={(dataUrl) => {
          if (!sig) return;
          setValue(`${name}.${sig.rowIndex}.${sig.colId}` as any, dataUrl, {
            shouldDirty: true,
            shouldValidate: true,
          });
        }}
      />
    </section>
  );
}
