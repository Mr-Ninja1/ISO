"use client";

import { useRef, useState, type CSSProperties, type Ref } from "react";
import { createPortal } from "react-dom";
import SignatureCanvas from "react-signature-canvas";
import { cropSignatureCanvas } from "@/lib/signatureCanvasProps";
import { resolveHtmlFormOrientation } from "@/lib/documents/htmlFormSchema";
import type { HtmlFormBlock, HtmlFormDocument, HtmlFormField, HtmlFormLogoBadge, HtmlFormTableHeaderGroup } from "@/types/htmlForm";

export type HtmlTableValues = Record<string, Array<Record<string, unknown>>>;
type PrintedMark = "check" | "cross";

function readMark(value: unknown): PrintedMark | undefined {
  if (value === "cross") return "cross";
  if (value === "check" || value === true || value === "true" || value === "on") return "check";
  return undefined;
}

function readChoiceMarks(value: unknown, options: string[]): Record<string, PrintedMark> {
  if (Array.isArray(value)) {
    const marks: Record<string, PrintedMark> = {};
    for (const item of value) {
      if (typeof item === "string") {
        const index = options.indexOf(item);
        if (index >= 0) marks[String(index)] = "check";
      } else if (item && typeof item === "object" && "option" in item && "mark" in item) {
        const index = options.indexOf(String((item as { option: unknown }).option));
        const mark = readMark((item as { mark: unknown }).mark);
        if (index >= 0 && mark) marks[String(index)] = mark;
      }
    }
    return marks;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("option" in value && "mark" in value) {
      const index = options.indexOf(String((value as { option: unknown }).option));
      const mark = readMark((value as { mark: unknown }).mark);
      return index >= 0 && mark ? { [index]: mark } : {};
    }
    return Object.fromEntries(Object.entries(value).filter(([index, mark]) => options[Number(index)] && readMark(mark)).map(([index, mark]) => [index, readMark(mark)!]));
  }
  if (typeof value === "string") {
    const index = options.indexOf(value);
    return index >= 0 ? { [index]: "check" } : {};
  }
  return {};
}

function nextMark(mark: PrintedMark | undefined): PrintedMark | undefined {
  return mark === undefined ? "check" : mark === "check" ? "cross" : undefined;
}

function toggleChoiceMark(value: unknown, optionIndex: number, options: string[], multiple: boolean): Record<string, PrintedMark> {
  const marks = readChoiceMarks(value, options);
  const current = marks[String(optionIndex)];
  const next = nextMark(current);
  if (current) {
    if (next) marks[String(optionIndex)] = next;
    else delete marks[String(optionIndex)];
  } else if (multiple) marks[String(optionIndex)] = "check";
  else return { [optionIndex]: "check" };
  return marks;
}

function MarkToggle({ mark, variant, disabled, label, onClick }: {
  mark?: PrintedMark;
  variant: "box" | "cell";
  disabled: boolean;
  label: string;
  onClick: () => void;
}) {
  return <button type="button" className={`html-form-mark html-form-mark-${variant}`} disabled={disabled} aria-label={`${label}: ${mark || "blank"}; click to cycle blank, check, cross`} title="Click to cycle blank, check, cross" onClick={onClick}>
    {mark === "check" ? "✓" : mark === "cross" ? "×" : ""}
  </button>;
}

function ChoiceMarkOption({ mark, disabled, label, text, compact = false, onClick }: {
  mark?: PrintedMark;
  disabled: boolean;
  label: string;
  text?: string;
  compact?: boolean;
  onClick: () => void;
}) {
  return <button type="button" className={`html-form-option html-form-option-button ${compact ? "html-form-option-compact" : ""}`} disabled={disabled} aria-pressed={Boolean(mark)} aria-label={`${label}: ${mark || "blank"}; click to cycle blank, check, cross`} onClick={onClick}>
    <span className="html-form-option-mark">{mark === "check" ? "✓" : mark === "cross" ? "×" : ""}</span><span>{text ?? label}</span>
  </button>;
}

function fieldStyle(theme: HtmlFormDocument["theme"]): CSSProperties {
  return { borderColor: theme.border };
}

function getTableHeaderGroups(block: Extract<HtmlFormBlock, { type: "table" }>): HtmlFormTableHeaderGroup[] | undefined {
  if (block.headerGroups?.length) return block.headerGroups;
  if (!block.columns.some((column) => column.group)) return undefined;
  const groups: HtmlFormTableHeaderGroup[] = [];
  for (let index = 0; index < block.columns.length;) {
    const column = block.columns[index]!;
    if (!column.group) {
      groups.push({ label: column.label, span: 1, rowSpan: 2 });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < block.columns.length && block.columns[end]!.group === column.group) end += 1;
    groups.push({ label: column.group, span: end - index });
    index = end;
  }
  return groups;
}

function HtmlLogoBadge({ badge }: { badge: HtmlFormLogoBadge }) {
  const shapeRadius = badge.kind !== "text" ? undefined
    : badge.shape === "circle" ? "50%"
      : badge.shape === "pill" ? "9999px"
        : badge.shape === "rounded" ? "3mm" : "0";
  const badgeStyle: CSSProperties = {
    width: `${badge.widthMm ?? 8}mm`,
    height: `${badge.heightMm ?? 8}mm`,
    ...(badge.kind === "text" ? { backgroundColor: badge.bgColor || "#000000", color: badge.textColor || "#ffffff", borderRadius: shapeRadius } : {}),
  };
  return <span aria-hidden={badge.kind === "image"} className={`html-form-logo-slot ${badge.kind === "text" ? "html-form-logo-badge" : "html-form-logo-slot-empty"}`} style={badgeStyle}>{badge.kind === "text" ? badge.text : null}</span>;
}

function HtmlSignatureInput({ field, value, disabled, onChange }: {
  field: HtmlFormField;
  value: unknown;
  disabled: boolean;
  onChange?: (key: string, value: unknown) => void;
}) {
  const signatureRef = useRef<SignatureCanvas | null>(null);
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<"draw" | "type">("draw");
  const [typedName, setTypedName] = useState(typeof value === "string" && !value.startsWith("data:image/") ? value : "");
  const imageValue = typeof value === "string" && value.startsWith("data:image/") ? value : "";
  return <>
    <button type="button" disabled={disabled} onClick={() => setOpen(true)} className="html-form-input html-form-signature html-form-signature-button" aria-label={`${field.label}: ${value ? "edit signature" : "add signature"}`}>
      {imageValue ? <img src={imageValue} alt="Saved signature" /> : typeof value === "string" && value ? value : <span className="html-form-signature-placeholder">{field.placeholder || "Tap to sign or type name"}</span>}
    </button>
    {open && typeof document !== "undefined" && createPortal(
      <div className="html-form-signature-modal" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
        <div className="html-form-signature-dialog" role="dialog" aria-modal="true" aria-label={`Complete ${field.label}`}>
          <div className="html-form-signature-dialog-head"><div><h2>Complete sign-off</h2><p>{field.label}</p></div><button type="button" aria-label="Close" onClick={() => setOpen(false)}>×</button></div>
          <div className="html-form-signature-tabs"><button type="button" aria-pressed={method === "draw"} onClick={() => setMethod("draw")}>Draw signature</button><button type="button" aria-pressed={method === "type"} onClick={() => setMethod("type")}>Type name</button></div>
          {method === "draw" ? <div className="html-form-signature-pad"><SignatureCanvas key={`${field.key}_draw`} ref={signatureRef} penColor="#071a36" minWidth={2} maxWidth={4} velocityFilterWeight={0.75} backgroundColor="rgba(255,255,255,0)" canvasProps={{ className: "html-form-signature-canvas", "aria-label": "Draw signature here" }} /></div>
            : <input autoFocus type="text" value={typedName} onChange={(event) => setTypedName(event.target.value)} placeholder="Type full name" className="html-form-signature-name" />}
          <div className="html-form-signature-actions"><button type="button" onClick={() => method === "draw" ? signatureRef.current?.clear() : setTypedName("")}>Clear</button><span /><button type="button" onClick={() => setOpen(false)}>Cancel</button><button type="button" onClick={() => {
            if (method === "draw") onChange?.(field.key, signatureRef.current && !signatureRef.current.isEmpty() ? cropSignatureCanvas(signatureRef.current.getCanvas()) : "");
            else onChange?.(field.key, typedName.trim());
            setOpen(false);
          }}>Save</button></div>
        </div>
      </div>, document.body,
    )}
  </>;
}

function InputField({
  field,
  value,
  disabled,
  theme,
  onChange,
}: {
  field: HtmlFormField;
  value: unknown;
  disabled: boolean;
  theme: HtmlFormDocument["theme"];
  onChange?: (key: string, value: unknown) => void;
}) {
  const base = "html-form-input";
  const stringValue = typeof value === "string" || typeof value === "number" ? String(value) : "";
  if (field.type === "choice" && field.options?.length) {
    const marks = readChoiceMarks(value, field.options);
    return <div className="html-form-options">
      {field.options.map((option, index) => {
        return <ChoiceMarkOption key={`${field.key}_${index}`} mark={marks[String(index)]} label={`${field.label}: ${option}`} text={option} disabled={disabled} onClick={() => onChange?.(field.key, toggleChoiceMark(value, index, field.options || [], field.multiple === true))} />;
      })}
    </div>;
  }
  if (field.type === "checkbox") {
    return <ChoiceMarkOption mark={readMark(value)} label={field.label} disabled={disabled} onClick={() => onChange?.(field.key, nextMark(readMark(value)) || "")} />;
  }
  if (field.type === "textarea") {
    return <textarea className={`${base} html-form-textarea`} aria-label={field.label} disabled={disabled} required={field.required} value={stringValue} placeholder={field.placeholder} onChange={(event) => onChange?.(field.key, event.target.value)} />;
  }
  if (field.type === "signature") return <HtmlSignatureInput field={field} value={value} disabled={disabled} onChange={onChange} />;
  const type = field.type === "temp" ? "number" : field.type;
  return <input
    className={base}
    aria-label={field.label}
    type={type}
    disabled={disabled}
    required={field.required}
    placeholder={field.placeholder}
    value={stringValue}
    onChange={(event) => onChange?.(field.key, event.target.value)}
    style={fieldStyle(theme)}
  />;
}

function RenderBlock({
  block,
  sectionTitle,
  theme,
  values,
  tableValues,
  interactive,
  onValueChange,
  onTableValueChange,
  onAddRow,
}: {
  block: HtmlFormBlock;
  sectionTitle?: string;
  theme: HtmlFormDocument["theme"];
  values: Record<string, unknown>;
  tableValues: HtmlTableValues;
  interactive: boolean;
  onValueChange?: (key: string, value: unknown) => void;
  onTableValueChange?: (tableKey: string, row: number, columnKey: string, value: unknown) => void;
  onAddRow?: (tableKey: string) => void;
}) {
  if (block.type === "paragraph") return <p className="html-form-paragraph">{block.text}</p>;
  if (block.type === "fields") return <div className="html-form-fields" style={{ gridTemplateColumns: `repeat(${block.columns}, minmax(0, 1fr))` }}>
    {block.rows.map((row, rowIndex) => <div key={`row_${rowIndex}`} className="html-form-field-row" style={{ gridTemplateColumns: `repeat(${block.columns}, minmax(0, 1fr))` }}>
      {row.map((item, itemIndex) => <div key={"key" in item && item.key ? item.key : `static_${rowIndex}_${itemIndex}`} className={`html-form-cell ${"type" in item && item.type === "static" ? "html-form-static-cell" : ""}`} style={{ gridColumn: `span ${Math.min(block.columns, item.span || 1)}`, borderColor: theme.border }}>
        <span className="html-form-label">{item.label}</span>
        {!("type" in item && item.type === "static") && <InputField field={item} value={values[item.key]} disabled={!interactive} theme={theme} onChange={onValueChange} />}
      </div>)}
    </div>)}
  </div>;
  if (block.type === "matrix") return <div className="html-form-matrix-wrap">
    {block.label && <div className="html-form-block-label">{block.label}</div>}
    <table className="html-form-matrix" style={{ borderColor: theme.border }}>
      <thead><tr><th aria-label="Question" />{block.options.map((option) => <th className="html-form-matrix-heading" key={option}>{option}</th>)}</tr></thead>
      <tbody>{block.items.map((item) => {
        const marks = readChoiceMarks(values[item.key], block.options);
        return <tr key={item.key}>
          <th scope="row">{item.label}</th>
          {block.options.map((option, index) => <td key={`${item.key}_${index}`}>
            <MarkToggle mark={marks[String(index)]} variant="cell" label={`${item.label}: ${option}`} disabled={!interactive} onClick={() => onValueChange?.(item.key, toggleChoiceMark(values[item.key], index, block.options, block.multiple === true))} />
          </td>)}
        </tr>;
      })}</tbody>
    </table>
  </div>;
  if (block.type === "choices") return <div className="html-form-choice-block"><span className="html-form-label">{block.field.label}</span><InputField field={block.field} value={values[block.field.key]} disabled={!interactive} theme={theme} onChange={onValueChange} /></div>;
  if (block.type === "textarea") return <div className="html-form-textarea-block"><span className="html-form-label">{block.field.label}</span><textarea rows={block.lines || 4} className="html-form-input html-form-textarea" aria-label={block.field.label} disabled={!interactive} required={block.field.required} value={typeof values[block.field.key] === "string" ? values[block.field.key] as string : ""} onChange={(event) => onValueChange?.(block.field.key, event.target.value)} /></div>;
  if (block.type === "signatures") return <div className="html-form-signatures" style={{ gridTemplateColumns: `repeat(${Math.min(4, block.fields.length)}, minmax(0, 1fr))` }}>
    {block.fields.map((field) => <div className="html-form-signature-cell" key={field.key}><span className="html-form-label">{field.label}</span><InputField field={field} value={values[field.key]} disabled={!interactive} theme={theme} onChange={onValueChange} /></div>)}
  </div>;
  const rows = tableValues[block.key] || [];
  const tableLabel = block.label || sectionTitle || "Form table";
  const headerGroups = getTableHeaderGroups(block);
  return <div className="html-form-table-wrap">
    {block.label && block.label.trim().toLocaleLowerCase() !== sectionTitle?.trim().toLocaleLowerCase() && <div className="html-form-table-title">{block.label}</div>}
    <table className="html-form-table" style={{ borderColor: theme.border }}>
      <colgroup>{block.columns.map((column) => <col key={column.key} style={{ width: column.width ? `${column.width}%` : undefined }} />)}</colgroup>
      {headerGroups?.length
        ? <thead>
          <tr>{headerGroups.map((group, groupIndex) => <th key={`group_${groupIndex}`} colSpan={group.span > 1 ? group.span : undefined} rowSpan={group.rowSpan === 2 ? 2 : undefined}>{group.label}</th>)}</tr>
          <tr>{headerGroups.flatMap((group, groupIndex) => group.rowSpan === 2 ? [] : block.columns.slice(headerGroups.slice(0, groupIndex).reduce((sum, item) => sum + item.span, 0), headerGroups.slice(0, groupIndex + 1).reduce((sum, item) => sum + item.span, 0)).map((column) => <th key={`sub_${column.key}`}>{column.label}</th>))}</tr>
        </thead>
        : <thead><tr>{block.columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>}
      <tbody>{rows.map((row, rowIndex) => <tr key={`${block.key}_${rowIndex}`}>
        {block.columns.map((column, columnIndex) => {
          const hasStaticRowLabel = columnIndex === 0 && block.rowLabels && rowIndex < block.rowLabels.length;
          if (hasStaticRowLabel) return <th scope="row" className="html-form-table-row-label" key={column.key}>{block.rowLabels![rowIndex]}</th>;
          return <td key={column.key}>
          {column.type === "signature"
            ? <HtmlSignatureInput field={{ key: `${block.key}_${rowIndex}_${column.key}`, label: column.label, type: "signature" }} value={row[column.key]} disabled={!interactive} onChange={(_, value) => onTableValueChange?.(block.key, rowIndex, column.key, value)} />
            : column.type === "checkbox"
            ? <MarkToggle mark={readMark(row[column.key])} variant="cell" label={`${tableLabel}, row ${rowIndex + 1}: ${column.label}`} disabled={!interactive} onClick={() => onTableValueChange?.(block.key, rowIndex, column.key, nextMark(readMark(row[column.key])) || "")} />
            : column.type === "choice"
              ? <div className="html-form-table-choice">{(column.options || []).map((option, optionIndex) => {
                const options = column.options || [];
                const marks = readChoiceMarks(row[column.key], options);
                return <ChoiceMarkOption key={`${column.key}_${optionIndex}`} compact mark={marks[String(optionIndex)]} label={`${tableLabel}, row ${rowIndex + 1}: ${column.label}, ${option}`} text={option} disabled={!interactive} onClick={() => onTableValueChange?.(block.key, rowIndex, column.key, toggleChoiceMark(row[column.key], optionIndex, options, column.multiple === true))} />;
              })}</div>
            : column.type === "textarea"
              ? <textarea aria-label={`${tableLabel}, row ${rowIndex + 1}: ${column.label}`} rows={2} disabled={!interactive} value={typeof row[column.key] === "string" ? row[column.key] as string : ""} onChange={(event) => onTableValueChange?.(block.key, rowIndex, column.key, event.target.value)} />
              : <input aria-label={`${tableLabel}, row ${rowIndex + 1}: ${column.label}`} type={column.type === "temp" ? "number" : column.type} disabled={!interactive} value={typeof row[column.key] === "string" || typeof row[column.key] === "number" ? String(row[column.key]) : ""} onChange={(event) => onTableValueChange?.(block.key, rowIndex, column.key, event.target.value)} />}
        </td>;
        })}
      </tr>)}</tbody>
    </table>
    {interactive && block.dynamicRows && <button type="button" onClick={() => onAddRow?.(block.key)} className="html-form-add-row">Add row</button>}
  </div>;
}

export function HtmlFormView({
  documentLayout,
  values = {},
  tableValues = {},
  interactive = false,
  onValueChange,
  onTableValueChange,
  onAddRow,
  className = "",
  ref,
}: {
  documentLayout: HtmlFormDocument;
  values?: Record<string, unknown>;
  tableValues?: HtmlTableValues;
  interactive?: boolean;
  onValueChange?: (key: string, value: unknown) => void;
  onTableValueChange?: (tableKey: string, row: number, columnKey: string, value: unknown) => void;
  onAddRow?: (tableKey: string) => void;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const theme = documentLayout.theme;
  const pageOrientation = resolveHtmlFormOrientation(documentLayout);
  const logoBadge = documentLayout.header?.logoBadge;
  const headerLayout = documentLayout.header?.layout || "plain";
  const hasDocumentMeta = Boolean(documentLayout.meta.documentNumber || documentLayout.meta.revision || documentLayout.meta.issueDate);
  const splitIdentityHeader = headerLayout === "panel" && Boolean(documentLayout.meta.organization && (logoBadge || hasDocumentMeta));
  const renderSection = (section: HtmlFormDocument["pages"][number]["sections"][number]) => <section className="html-form-section" key={section.id}>
    {section.title && <h2>{section.title}</h2>}
    <div className="html-form-section-content">{section.blocks.map((block, blockIndex) => <RenderBlock
      key={`${section.id}_${blockIndex}`}
      block={block}
      sectionTitle={section.title}
      theme={theme}
      values={values}
      tableValues={tableValues}
      interactive={interactive}
      onValueChange={onValueChange}
      onTableValueChange={onTableValueChange}
      onAddRow={onAddRow}
    />)}</div>
  </section>;
  const renderSections = (sections: HtmlFormDocument["pages"][number]["sections"]) => {
    const result = [];
    for (let index = 0; index < sections.length;) {
      const current = sections[index]!;
      if (!current.split) {
        result.push(renderSection(current));
        index += 1;
        continue;
      }
      const grouped: typeof sections = [];
      while (index < sections.length && sections[index]!.split?.id === current.split.id) {
        grouped.push(sections[index]!);
        index += 1;
      }
      const columns: Array<typeof sections> = Array.from({ length: current.split.columns }, () => []);
      for (const section of grouped) if (section.split && columns[section.split.column]) columns[section.split.column]!.push(section);
      result.push(<div key={`split_${current.split.id}`} className="html-form-split" style={{ gridTemplateColumns: current.split.widths.map((width) => `${width}fr`).join(" ") }}>
        {columns.map((columnSections, columnIndex) => <div key={`${current.split!.id}_${columnIndex}`} className="html-form-split-column">{columnSections.map(renderSection)}</div>)}
      </div>);
    }
    return result;
  };
  return <div ref={ref} className={`html-form-document ${className}`} style={{ "--html-form-primary": theme.primary, "--html-form-border": theme.border } as CSSProperties}>
    {documentLayout.pages.map((page, pageIndex) => <article className={`html-form-page html-form-page-${pageOrientation} pdf-page-node`} data-orientation={pageOrientation} key={`page_${pageIndex}`}>
      {headerLayout === "custom" ? <header className="html-form-header html-form-header-custom">{renderSections(documentLayout.header?.sections || [])}</header> : headerLayout !== "none" && <header className={`html-form-header ${splitIdentityHeader ? "html-form-header-with-identity" : ""} ${headerLayout === "plain" ? "html-form-header-plain" : ""}`}>
        {splitIdentityHeader ? <>
          <div className="html-form-header-identity">
            {logoBadge && <HtmlLogoBadge badge={logoBadge} />}
            <div className="html-form-organization">{documentLayout.meta.organization}</div>
          </div>
          <div className="html-form-header-title"><h1>{documentLayout.meta.title}</h1>{documentLayout.meta.subtitle && <p>{documentLayout.meta.subtitle}</p>}</div>
        </> : <div className={`html-form-brand ${logoBadge ? "html-form-brand-with-logo" : ""}`}>
          {logoBadge && <HtmlLogoBadge badge={logoBadge} />}
          <div className="html-form-brand-main">
            {documentLayout.meta.organization && <div className="html-form-organization">{documentLayout.meta.organization}</div>}
            <h1>{documentLayout.meta.title}</h1>
            {documentLayout.meta.subtitle && <p>{documentLayout.meta.subtitle}</p>}
          </div>
        </div>}
        {headerLayout === "panel" && (documentLayout.meta.documentNumber || documentLayout.meta.revision || documentLayout.meta.issueDate || documentLayout.pages.length > 1) && <div className="html-form-doc-meta">
          {documentLayout.meta.documentNumber && <div><b>Doc No:</b> {documentLayout.meta.documentNumber}</div>}
          {documentLayout.meta.revision && <div><b>Rev:</b> {documentLayout.meta.revision}</div>}
          {documentLayout.meta.issueDate && <div><b>Issued:</b> {documentLayout.meta.issueDate}</div>}
          {documentLayout.pages.length > 1 && <div><b>Page:</b> {pageIndex + 1} of {documentLayout.pages.length}</div>}
        </div>}
      </header>}
      {renderSections(page.sections)}
    </article>)}
  </div>;
}
