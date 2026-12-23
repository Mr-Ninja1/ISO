import type { HtmlFormBlock, HtmlFormDocument, HtmlFormField, HtmlFormSection } from "@/types/htmlForm";
import type { HtmlTableValues } from "@/components/forms/HtmlFormView";
import { resolveHtmlFormOrientation } from "@/lib/documents/htmlFormSchema";

type Mark = "check" | "cross";
type Font = import("pdf-lib").PDFFont;
type Page = import("pdf-lib").PDFPage;
type Image = import("pdf-lib").PDFImage;
type Color = import("pdf-lib").Color;
type TableBlock = Extract<HtmlFormBlock, { type: "table" }>;

const PT_PER_MM = 72 / 25.4;
const mm = (value: number) => value * PT_PER_MM;
const PAGE_MARGIN_X = mm(12);
const PAGE_MARGIN_Y = mm(10);
const SECTION_GAP = mm(3);
const WHITE = "#ffffff";

function pdfColor(hex: string, rgb: typeof import("pdf-lib").rgb): Color {
  const safe = /^#[0-9a-f]{6}$/i.test(hex) ? hex.slice(1) : "000000";
  return rgb(Number.parseInt(safe.slice(0, 2), 16) / 255, Number.parseInt(safe.slice(2, 4), 16) / 255, Number.parseInt(safe.slice(4, 6), 16) / 255);
}

function wrapText(value: string, font: Font, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of String(value ?? "").split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const character of word) {
        const next = line + character;
        if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
          lines.push(line);
          line = character;
        } else line = next;
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [""];
}

function drawTextBox(
  page: Page,
  font: Font,
  text: string,
  x: number,
  top: number,
  width: number,
  height: number,
  pageHeight: number,
  options: { size?: number; color?: Color; bold?: boolean; align?: "left" | "center" | "right"; padding?: number; valign?: "top" | "middle" } = {},
) {
  const padding = options.padding ?? 3;
  const maxWidth = Math.max(1, width - padding * 2);
  const maxHeight = Math.max(1, height - padding * 2);
  let size = options.size ?? 8;
  let lines = wrapText(text, font, size, maxWidth);
  const lineHeight = size * 1.2;
  while (size > 5.5 && (lines.length * lineHeight > maxHeight || lines.some((line) => font.widthOfTextAtSize(line, size) > maxWidth))) {
    size -= 0.25;
    lines = wrapText(text, font, size, maxWidth);
  }
  const actualLineHeight = size * 1.2;
  let yTop = top + padding;
  if (options.valign === "middle") yTop += Math.max(0, (maxHeight - Math.min(maxHeight, lines.length * actualLineHeight)) / 2);
  const visibleLines = lines.slice(0, Math.max(1, Math.floor(maxHeight / actualLineHeight)));
  visibleLines.forEach((line, index) => {
    const lineWidth = font.widthOfTextAtSize(line, size);
    const textX = options.align === "center" ? x + (width - lineWidth) / 2
      : options.align === "right" ? x + width - padding - lineWidth
        : x + padding;
    const y = pageHeight - yTop - size - index * actualLineHeight;
    const draw = (dx: number) => page.drawText(line, { x: textX + dx, y, size, font, color: options.color });
    draw(0);
    if (options.bold) draw(0.18);
  });
}

function rect(page: Page, pageHeight: number, x: number, top: number, width: number, height: number, options: { fill?: Color; border?: Color; borderWidth?: number } = {}) {
  page.drawRectangle({ x, y: pageHeight - top - height, width, height, ...(options.fill ? { color: options.fill } : {}), ...(options.border ? { borderColor: options.border, borderWidth: options.borderWidth ?? 0.55 } : {}) });
}

function line(page: Page, pageHeight: number, x1: number, top1: number, x2: number, top2: number, color: Color, thickness = 0.65) {
  page.drawLine({ start: { x: x1, y: pageHeight - top1 }, end: { x: x2, y: pageHeight - top2 }, color, thickness });
}

function drawCheck(page: Page, pageHeight: number, x: number, top: number, width: number, height: number, color: Color) {
  line(page, pageHeight, x + width * 0.18, top + height * 0.54, x + width * 0.42, top + height * 0.78, color, Math.max(1.1, Math.min(width, height) * 0.12));
  line(page, pageHeight, x + width * 0.42, top + height * 0.78, x + width * 0.84, top + height * 0.22, color, Math.max(1.1, Math.min(width, height) * 0.12));
}

function drawCross(page: Page, pageHeight: number, x: number, top: number, width: number, height: number, color: Color) {
  const insetX = width * 0.22;
  const insetY = height * 0.22;
  const thickness = Math.max(1.1, Math.min(width, height) * 0.11);
  line(page, pageHeight, x + insetX, top + insetY, x + width - insetX, top + height - insetY, color, thickness);
  line(page, pageHeight, x + insetX, top + height - insetY, x + width - insetX, top + insetY, color, thickness);
}

function readMark(value: unknown): Mark | undefined {
  if (value === "cross") return "cross";
  if (value === "check" || value === true || value === "true" || value === "on") return "check";
  return undefined;
}

function readChoiceMarks(value: unknown, options: string[]): Record<string, Mark> {
  const marks: Record<string, Mark> = {};
  const add = (option: unknown, mark: unknown) => {
    const index = options.indexOf(String(option));
    const parsed = readMark(mark);
    if (index >= 0 && parsed) marks[String(index)] = parsed;
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string") add(item, "check");
      else if (item && typeof item === "object" && "option" in item && "mark" in item) add((item as { option: unknown }).option, (item as { mark: unknown }).mark);
    }
  } else if (value && typeof value === "object") {
    if ("option" in value && "mark" in value) add((value as { option: unknown }).option, (value as { mark: unknown }).mark);
    else for (const [index, mark] of Object.entries(value)) if (options[Number(index)]) {
      const parsed = readMark(mark);
      if (parsed) marks[index] = parsed;
    }
  } else if (typeof value === "string") add(value, "check");
  return marks;
}

function markBox(page: Page, pageHeight: number, font: Font, option: string, mark: Mark | undefined, x: number, top: number, size: number, border: Color, ink: Color) {
  rect(page, pageHeight, x, top, size, size, { border, borderWidth: 0.65 });
  if (mark === "check") drawCheck(page, pageHeight, x + 0.5, top + 0.5, size - 1, size - 1, ink);
  else if (mark === "cross") drawCross(page, pageHeight, x + 0.5, top + 0.5, size - 1, size - 1, ink);
  void font;
  void option;
}

function drawCellMark(page: Page, pageHeight: number, mark: Mark | undefined, x: number, top: number, width: number, height: number, ink: Color) {
  if (!mark) return;
  const size = Math.min(mm(4), width * 0.44, height * 0.52);
  const markX = x + (width - size) / 2;
  const markTop = top + (height - size) / 2;
  if (mark === "check") drawCheck(page, pageHeight, markX, markTop, size, size, ink);
  else drawCross(page, pageHeight, markX, markTop, size, size, ink);
}

function textDataUrl(value: string) {
  const match = value.match(/^data:(image\/(?:png|jpeg));base64,([a-z0-9+/=]+)$/i);
  if (!match) return null;
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { mime: match[1]!.toLowerCase(), bytes };
}

function groupedHeaders(block: TableBlock) {
  if (block.headerGroups?.length) return block.headerGroups;
  if (!block.columns.some((column) => column.group)) return undefined;
  const groups: NonNullable<TableBlock["headerGroups"]> = [];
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

export async function generateHtmlFormVectorPdf(
  layout: HtmlFormDocument,
  values: Record<string, unknown>,
  tableValues: HtmlTableValues,
  documentTitle = layout.meta.title,
  photoEvidence: string[] = [],
): Promise<Blob> {
  const { PDFDocument, rgb } = await import("pdf-lib");
  const fontkitModule = await import("@pdf-lib/fontkit");
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkitModule.default);
  const fontResponse = await fetch("/fonts/NotoSans-Regular.ttf");
  if (!fontResponse.ok) throw new Error("Could not load the PDF text font.");
  const font = await pdf.embedFont(await fontResponse.arrayBuffer(), { subset: true });
  pdf.setTitle(documentTitle);
  pdf.setSubject(layout.meta.title);

  const primary = pdfColor(layout.theme.primary, rgb);
  const border = pdfColor(layout.theme.border, rgb);
  const ink = pdfColor("#111111", rgb);
  const white = pdfColor(WHITE, rgb);
  const muted = pdfColor("#475569", rgb);
  const pages: Page[] = [];
  const imageCache = new Map<string, Image>();
  const orientation = resolveHtmlFormOrientation(layout);
  const pageSize = orientation === "landscape" ? [mm(297), mm(210)] : [mm(210), mm(297)];
  const pageWidth = pageSize[0]!;
  const pageHeight = pageSize[1]!;
  const headerLayout = layout.header?.layout || "panel";
  const contentX = PAGE_MARGIN_X;
  const contentWidth = pageWidth - PAGE_MARGIN_X * 2;
  const contentBottom = pageHeight - PAGE_MARGIN_Y;
  const headerHeight = headerLayout === "plain" ? mm(17) : headerLayout === "none" || headerLayout === "custom" ? 0 : mm(22);
  const bodyStart = PAGE_MARGIN_Y + headerHeight + (headerLayout === "none" || headerLayout === "custom" ? 0 : SECTION_GAP);
  let currentPage: Page;
  let cursorTop = bodyStart;
  let physicalPageNumber = 0;

  async function drawImageValue(page: Page, value: unknown, x: number, top: number, width: number, height: number) {
    if (typeof value !== "string" || !value.startsWith("data:image/")) return false;
    let image = imageCache.get(value);
    if (!image) {
      const decoded = textDataUrl(value);
      if (!decoded) return false;
      image = decoded.mime === "image/png" ? await pdf.embedPng(decoded.bytes) : await pdf.embedJpg(decoded.bytes);
      imageCache.set(value, image);
    }
    const scale = Math.min(width / image.width, height / image.height);
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    page.drawImage(image, { x: x + (width - drawWidth) / 2, y: pageHeight - top - (height + drawHeight) / 2, width: drawWidth, height: drawHeight });
    return true;
  }

  function drawPageHeader(page: Page, pageNumber: number) {
    const x = contentX;
    const top = PAGE_MARGIN_Y;
    if (headerLayout === "none" || headerLayout === "custom") return;
    if (headerLayout === "plain") {
      const logo = layout.header?.logoBadge;
      if (logo) {
        const logoW = mm(logo.widthMm ?? 8);
        const logoH = mm(logo.heightMm ?? 8);
        const logoX = x + mm(2);
        const logoTop = top + (headerHeight - logoH) / 2;
        if (logo.kind === "text") {
          const logoFill = pdfColor(logo.bgColor || "#000000", rgb);
          rect(page, pageHeight, logoX, logoTop, logoW, logoH, { fill: logoFill, border: logoFill, borderWidth: 0.5 });
          drawTextBox(page, font, logo.text, logoX, logoTop, logoW, logoH, pageHeight, { size: 9, color: logo.textColor ? pdfColor(logo.textColor, rgb) : white, bold: true, align: "center", valign: "middle", padding: 1 });
        }
      }
      const leftReserve = logo ? mm(logo.widthMm ?? 8) + mm(6) : mm(2);
      const centerX = x + leftReserve;
      const centerWidth = contentWidth - leftReserve - mm(2);
      if (layout.meta.organization) drawTextBox(page, font, layout.meta.organization, centerX, top + mm(1), centerWidth, mm(3.5), pageHeight, { size: 7, color: ink, bold: true, align: "center", valign: "middle", padding: 0 });
      drawTextBox(page, font, layout.meta.title, centerX, top + mm(layout.meta.organization ? 4.8 : 2.2), centerWidth, mm(8), pageHeight, { size: layout.meta.title.length > 48 ? 11 : 15, color: primary, bold: true, align: "center", valign: "middle", padding: 0.5 });
      if (layout.meta.subtitle) drawTextBox(page, font, layout.meta.subtitle, centerX, top + mm(12.5), centerWidth, mm(4), pageHeight, { size: 7, color: ink, align: "center", valign: "middle", padding: 0.5 });
      return;
    }
    const hasMeta = Boolean(layout.meta.documentNumber || layout.meta.revision || layout.meta.issueDate || layout.pages.length > 1);
    const logo = layout.header?.logoBadge;
    const splitIdentity = Boolean(layout.meta.organization && (logo || hasMeta));
    const metaWidth = hasMeta ? mm(32) : 0;
    const identityWidth = splitIdentity ? contentWidth * 0.28 : 0;
    const titleX = x + identityWidth;
    const titleWidth = contentWidth - identityWidth - metaWidth;
    rect(page, pageHeight, x, top, contentWidth, headerHeight, { border, borderWidth: 0.8 });
    if (splitIdentity) {
      line(page, pageHeight, titleX, top, titleX, top + headerHeight, border, 0.8);
      if (metaWidth) line(page, pageHeight, x + contentWidth - metaWidth, top, x + contentWidth - metaWidth, top + headerHeight, border, 0.8);
      let organizationX = x + mm(4);
      if (logo?.kind === "text") {
        const logoW = mm(logo.widthMm ?? 8);
        const logoH = mm(logo.heightMm ?? 8);
        const logoTop = top + (headerHeight - logoH) / 2;
        const logoFill = pdfColor(logo.bgColor || "#000000", rgb);
        rect(page, pageHeight, organizationX, logoTop, logoW, logoH, { fill: logoFill, border: logoFill, borderWidth: 0.5 });
        drawTextBox(page, font, logo.text, organizationX, logoTop, logoW, logoH, pageHeight, { size: 9, color: logo.textColor ? pdfColor(logo.textColor, rgb) : white, bold: true, align: "center", valign: "middle", padding: 1 });
        organizationX += logoW + mm(2);
      } else if (logo?.kind === "image") organizationX += mm(logo.widthMm ?? 8) + mm(2);
      drawTextBox(page, font, layout.meta.organization || "", organizationX, top + mm(5), identityWidth - (organizationX - x) - mm(2), mm(12), pageHeight, { size: 7, color: ink, bold: true, align: "center", valign: "middle", padding: 1 });
    } else if (metaWidth) {
      line(page, pageHeight, x + contentWidth - metaWidth, top, x + contentWidth - metaWidth, top + headerHeight, border, 0.8);
    }

    const titleAreaX = splitIdentity ? titleX : x;
    const titleAreaWidth = splitIdentity ? titleWidth : contentWidth - metaWidth;
    const orgTop = top + mm(2.4);
    let titleTop = top + mm(5.2);
    if (!splitIdentity && layout.meta.organization) {
      drawTextBox(page, font, layout.meta.organization, titleAreaX + mm(2), orgTop, titleAreaWidth - mm(4), mm(4), pageHeight, { size: 6.5, color: primary, bold: true, align: "center", valign: "middle", padding: 0 });
      titleTop += mm(2.4);
    }
    const titleFontSize = layout.meta.title.length > 48 ? 11 : layout.meta.title.length > 32 ? 13 : 15;
    drawTextBox(page, font, layout.meta.title, titleAreaX + mm(2), titleTop, titleAreaWidth - mm(4), mm(9), pageHeight, { size: titleFontSize, color: primary, bold: true, align: "center", valign: "middle", padding: 0.5 });
    if (layout.meta.subtitle) drawTextBox(page, font, layout.meta.subtitle, titleAreaX + mm(2), top + mm(15.5), titleAreaWidth - mm(4), mm(4), pageHeight, { size: 6.8, color: muted, align: "center", valign: "middle", padding: 0.5 });

    if (metaWidth) {
      const metaX = x + contentWidth - metaWidth + mm(2);
      const metaLines = [layout.meta.documentNumber && `Doc No: ${layout.meta.documentNumber}`, layout.meta.revision && `Rev: ${layout.meta.revision}`, layout.meta.issueDate && `Issued: ${layout.meta.issueDate}`, `Page: ${pageNumber}`].filter(Boolean) as string[];
      metaLines.forEach((value, index) => drawTextBox(page, font, value, metaX, top + mm(2) + index * mm(4.2), metaWidth - mm(4), mm(4), pageHeight, { size: 6.4, color: ink, padding: 0, valign: "middle" }));
    }
  }

  function newPhysicalPage() {
    currentPage = pdf.addPage(pageSize as [number, number]);
    physicalPageNumber += 1;
    if (physicalPageNumber === 1) {
      drawPageHeader(currentPage, physicalPageNumber);
      cursorTop = bodyStart;
    } else cursorTop = PAGE_MARGIN_Y;
    return currentPage;
  }

  function addFooterNumbers() {
    for (let index = 0; index < pdf.getPageCount(); index += 1) {
      const page = pdf.getPage(index);
      drawTextBox(page, font, `Page ${index + 1} of ${pdf.getPageCount()}`, pageWidth - PAGE_MARGIN_X - mm(32), pageHeight - mm(7), mm(32), mm(4), pageHeight, { size: 6, color: muted, align: "right", padding: 0 });
    }
  }

  function ensureSpace(height: number, continuationTitle?: string) {
    if (cursorTop + height <= contentBottom) return false;
    newPhysicalPage();
    if (continuationTitle) drawSectionTitle(currentPage, continuationTitle, contentX, contentWidth, cursorTop, true);
    return true;
  }

  function drawSectionTitle(page: Page, title: string, x: number, width: number, top: number, continued = false) {
    const height = mm(7.2);
    rect(page, pageHeight, x, top, width, height, { fill: primary, border: primary, borderWidth: 0.55 });
    drawTextBox(page, font, `${title}${continued ? " (continued)" : ""}`, x + mm(1.2), top + mm(0.3), width - mm(2.4), height - mm(0.6), pageHeight, { size: 8, color: white, bold: true, valign: "middle", padding: 0.5 });
  }

  function optionHeight(field: HtmlFormField, width: number, value: unknown, compact = false) {
    const options = field.type === "checkbox" ? [""] : field.options || [];
    const size = compact ? mm(2.5) : mm(3.2);
    const textSize = compact ? 5.8 : 7;
    let x = 0;
    let rows = 1;
    for (const option of options) {
      const optionWidth = size + mm(1) + font.widthOfTextAtSize(option, textSize) + mm(compact ? 1 : 2.5);
      if (x && x + optionWidth > width) { rows += 1; x = 0; }
      x += optionWidth;
    }
    void value;
    return rows * (size + mm(compact ? 1 : 1.7));
  }

  function drawOptions(page: Page, field: HtmlFormField, value: unknown, x: number, top: number, width: number, height: number, compact = false) {
    const options = field.type === "checkbox" ? [""] : field.options || [];
    const marks: Record<string, Mark | undefined> = field.type === "checkbox" ? { "0": readMark(value) } : readChoiceMarks(value, options);
    const boxSize = compact ? mm(2.4) : mm(3.1);
    const fontSize = compact ? 5.8 : 7;
    const gap = mm(compact ? 1 : 2.5);
    let cursorX = x + mm(1);
    let cursorTop = top + mm(1);
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index]!;
      const textWidth = font.widthOfTextAtSize(option, fontSize);
      const itemWidth = boxSize + mm(1) + textWidth + gap;
      if (cursorX > x + mm(1) && cursorX + itemWidth > x + width - mm(1)) {
        cursorX = x + mm(1);
        cursorTop += boxSize + mm(compact ? 1 : 1.7);
      }
      markBox(page, pageHeight, font, option, marks[String(index)], cursorX, cursorTop, boxSize, border, primary);
      if (option) drawTextBox(page, font, option, cursorX + boxSize + mm(1), cursorTop - mm(0.35), Math.max(1, width - (cursorX - x) - boxSize - mm(2)), boxSize + mm(1), pageHeight, { size: fontSize, color: ink, padding: 0, valign: "middle" });
      cursorX += itemWidth;
    }
    return Math.min(height, cursorTop - top + boxSize + mm(1));
  }

  async function drawValue(page: Page, value: unknown, type: HtmlFormField["type"], x: number, top: number, width: number, height: number, fontSize = 8, align: "left" | "center" = "left") {
    if (type === "signature" && await drawImageValue(page, value, x + mm(1), top + mm(0.7), width - mm(2), height - mm(1.4))) return;
    const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
    if (type === "checkbox") {
      drawCellMark(page, pageHeight, readMark(value), x, top, width, height, primary);
      return;
    }
    if (text.startsWith("data:image/")) return;
    drawTextBox(page, font, text, x, top, width, height, pageHeight, { size: fontSize, color: ink, align, valign: "middle", padding: mm(1) });
  }

  function widthsForFields(columns: number, row: Array<HtmlFormField | { type: "static"; key?: string; label: string; span?: number }>, width: number, originX = contentX) {
    let offset = 0;
    return row.map((item) => {
      const span = Math.max(1, Math.min(columns, item.span || 1));
      const x = originX + offset * width / columns;
      const cellWidth = span * width / columns;
      offset += span;
      return { item, x, width: cellWidth };
    });
  }

  function estimateFieldRowHeight(block: Extract<HtmlFormBlock, { type: "fields" }>, row: Array<HtmlFormField | { type: "static"; key?: string; label: string; span?: number }>, width: number, originX = contentX) {
    const cells = widthsForFields(block.columns, row, width, originX);
      return Math.max(mm(12), ...cells.map(({ item, width: cellWidth }) => {
      const labelLines = wrapText(item.label, font, 7.5, cellWidth - mm(3)).length;
      if (!("type" in item) || item.type !== "static") {
        if (item.type === "textarea") return mm(20) + labelLines * 9;
        if (item.type === "choice" || item.type === "checkbox") return mm(3) + labelLines * 9 + optionHeight(item as HtmlFormField, cellWidth - mm(4), values[item.key]);
        if (item.type === "signature") return mm(18) + labelLines * 9;
      }
      return mm(4) + labelLines * 9;
    }));
  }

  async function drawFieldRow(block: Extract<HtmlFormBlock, { type: "fields" }>, row: Array<HtmlFormField | { type: "static"; key?: string; label: string; span?: number }>, top: number, width: number, originX = contentX) {
    const cells = widthsForFields(block.columns, row, width, originX);
    const rowHeight = estimateFieldRowHeight(block, row, width, originX);
    for (const { item, x, width: cellWidth } of cells) {
      rect(currentPage, pageHeight, x, top, cellWidth, rowHeight, { border, borderWidth: 0.38 });
      drawTextBox(currentPage, font, item.label, x + mm(1), top + mm(0.7), cellWidth - mm(2), mm(4.5), pageHeight, { size: 7.2, color: ink, bold: true, padding: 0.2 });
      if ("type" in item && item.type === "static") continue;
      const field = item as HtmlFormField;
      const fieldValue = values[field.key];
      const labelHeight = mm(5.1);
      if (field.type === "choice" || field.type === "checkbox") {
        drawOptions(currentPage, field, fieldValue, x + mm(1), top + labelHeight, cellWidth - mm(2), rowHeight - labelHeight);
      } else if (field.type === "textarea") {
        const innerTop = top + labelHeight;
        const innerHeight = rowHeight - labelHeight - mm(1);
        rect(currentPage, pageHeight, x + mm(1), innerTop, cellWidth - mm(2), innerHeight, { border, borderWidth: 0.38 });
        await drawValue(currentPage, fieldValue, field.type, x + mm(1), innerTop, cellWidth - mm(2), innerHeight, 7.5);
      } else if (field.type === "signature") {
        const inputTop = top + labelHeight;
        const inputHeight = Math.max(mm(4), rowHeight - labelHeight - mm(1));
        await drawValue(currentPage, fieldValue, field.type, x + mm(1), inputTop, cellWidth - mm(2), inputHeight, 8);
        line(currentPage, pageHeight, x + mm(1.5), top + rowHeight - mm(1.3), x + cellWidth - mm(1.5), top + rowHeight - mm(1.3), border, 0.5);
      } else {
        const inputTop = top + labelHeight;
        const inputHeight = Math.max(mm(4), rowHeight - labelHeight - mm(1.5));
        await drawValue(currentPage, fieldValue, field.type, x + mm(1), inputTop, cellWidth - mm(2), inputHeight, 8);
        line(currentPage, pageHeight, x + mm(1.5), top + rowHeight - mm(1.3), x + cellWidth - mm(1.5), top + rowHeight - mm(1.3), border, 0.5);
      }
    }
    return rowHeight;
  }

  function matrixRowHeight(label: string, width: number) {
    const firstWidth = width * 0.4;
    const lines = wrapText(label, font, 7, firstWidth - mm(2)).length;
    return Math.max(mm(8.5), lines * 9 + mm(2));
  }

  function drawMatrixHeader(page: Page, block: Extract<HtmlFormBlock, { type: "matrix" }>, x: number, top: number, width: number) {
    const height = mm(7.2);
    const firstWidth = width * 0.4;
    const restWidth = width - firstWidth;
    const colWidth = restWidth / block.options.length;
    rect(page, pageHeight, x, top, firstWidth, height, { fill: primary, border: white, borderWidth: 0.45 });
    block.options.forEach((option, index) => {
      rect(page, pageHeight, x + firstWidth + index * colWidth, top, colWidth, height, { fill: primary, border: white, borderWidth: 0.45 });
      drawTextBox(page, font, option, x + firstWidth + index * colWidth, top, colWidth, height, pageHeight, { size: 6.5, color: white, bold: true, align: "center", valign: "middle", padding: 1 });
    });
    return height;
  }

  function drawMatrixRowAt(page: Page, block: Extract<HtmlFormBlock, { type: "matrix" }>, item: { key: string; label: string }, x: number, top: number, width: number) {
    const height = matrixRowHeight(item.label, width);
    const firstWidth = width * 0.4;
    const rest = width - firstWidth;
    const each = rest / block.options.length;
    rect(page, pageHeight, x, top, firstWidth, height, { border, borderWidth: 0.38 });
    drawTextBox(page, font, item.label, x, top, firstWidth, height, pageHeight, { size: 7, color: ink, padding: mm(1), valign: "middle" });
    const marks = readChoiceMarks(values[item.key], block.options);
    block.options.forEach((_, index) => {
      const cellX = x + firstWidth + index * each;
      rect(page, pageHeight, cellX, top, each, height, { border, borderWidth: 0.38 });
      drawCellMark(page, pageHeight, marks[String(index)], cellX, top, each, height, primary);
    });
    return height;
  }

  function columnWidths(block: TableBlock, width: number) {
    const configured = block.columns.map((column) => column.width || 0);
    const total = configured.reduce((sum, item) => sum + item, 0);
    if (!total) return configured.map(() => width / configured.length);
    const missingCount = configured.filter((value) => value === 0).length;
    const missingShare = missingCount && total < 100 ? (100 - total) / missingCount : 0;
    const normalizedTotal = total + missingShare * missingCount;
    return configured.map((item) => width * (item || missingShare || (100 / configured.length)) / normalizedTotal);
  }

  function drawTableHeader(page: Page, block: TableBlock, x: number, top: number, width: number) {
    const widths = columnWidths(block, width);
    const groups = groupedHeaders(block);
    const hasTwoRows = Boolean(groups?.some((group) => group.rowSpan !== 2));
    const h1 = mm(groups ? 6.6 : 8.6);
    const h2 = hasTwoRows ? mm(6.6) : 0;
    if (!groups?.length) {
      let offset = x;
      block.columns.forEach((column, index) => {
        rect(page, pageHeight, offset, top, widths[index]!, h1, { fill: primary, border: white, borderWidth: 0.35 });
        drawTextBox(page, font, column.label, offset, top, widths[index]!, h1, pageHeight, { size: 6.7, color: white, bold: true, align: "center", valign: "middle", padding: 1 });
        offset += widths[index]!;
      });
      return h1;
    }

    let columnOffset = 0;
    let xOffset = x;
    groups.forEach((group) => {
      const span = Math.min(group.span, block.columns.length - columnOffset);
      const cellWidth = widths.slice(columnOffset, columnOffset + span).reduce((sum, value) => sum + value, 0);
      const cellHeight = group.rowSpan === 2 ? h1 + h2 : h1;
      rect(page, pageHeight, xOffset, top, cellWidth, cellHeight, { fill: primary, border: white, borderWidth: 0.35 });
      drawTextBox(page, font, group.label, xOffset, top, cellWidth, cellHeight, pageHeight, { size: 6.6, color: white, bold: true, align: "center", valign: "middle", padding: 1 });
      xOffset += cellWidth;
      columnOffset += span;
    });
    if (hasTwoRows) {
      let columnIndex = 0;
      let colX = x;
      for (const group of groups) {
        const span = Math.min(group.span, block.columns.length - columnIndex);
        if (group.rowSpan !== 2) for (let local = 0; local < span; local += 1) {
          const column = block.columns[columnIndex + local]!;
          const cellX = colX + widths.slice(columnIndex, columnIndex + local).reduce((sum, value) => sum + value, 0);
          rect(page, pageHeight, cellX, top + h1, widths[columnIndex + local]!, h2, { fill: primary, border: white, borderWidth: 0.35 });
          drawTextBox(page, font, column.label, cellX, top + h1, widths[columnIndex + local]!, h2, pageHeight, { size: 6.3, color: white, bold: true, align: "center", valign: "middle", padding: 0.8 });
        }
        colX += widths.slice(columnIndex, columnIndex + span).reduce((sum, value) => sum + value, 0);
        columnIndex += span;
      }
    }
    return h1 + h2;
  }

  function tableRowHeight(block: TableBlock, row: Record<string, unknown>, widths: number[]) {
    return Math.max(mm(8.5), ...block.columns.map((column, index) => {
      const value = row[column.key];
      if (column.type === "checkbox") return mm(8.5);
      if (column.type === "choice") return Math.max(mm(8.5), optionHeight({ key: column.key, label: column.label, type: "choice", options: column.options || [] }, widths[index]! - mm(2), value, true));
      if (column.type === "signature" && typeof value === "string" && value.startsWith("data:image/")) return mm(14);
      return Math.max(mm(8.5), wrapText(typeof value === "string" || typeof value === "number" ? String(value) : "", font, 7, widths[index]! - mm(3)).length * 9 + mm(2));
    }));
  }

  function tableHeaderHeight(block: TableBlock) {
    const groups = groupedHeaders(block);
    if (!groups) return mm(8.6);
    return mm(6.6 * (groups.some((group) => group.rowSpan !== 2) ? 2 : 1));
  }

  async function drawTableRow(page: Page, block: TableBlock, row: Record<string, unknown>, rowIndex: number, x: number, top: number, widths: number[], height: number) {
    let cellX = x;
    for (let index = 0; index < block.columns.length; index += 1) {
      const column = block.columns[index]!;
      const cellWidth = widths[index]!;
      const staticLabel = index === 0 && block.rowLabels?.[rowIndex];
      rect(page, pageHeight, cellX, top, cellWidth, height, { border, borderWidth: 0.38 });
      if (staticLabel) drawTextBox(page, font, staticLabel, cellX, top, cellWidth, height, pageHeight, { size: 7, color: ink, valign: "middle", padding: mm(1.2) });
      else if (column.type === "checkbox") drawCellMark(page, pageHeight, readMark(row[column.key]), cellX, top, cellWidth, height, primary);
      else if (column.type === "choice") {
        drawOptions(page, { key: column.key, label: column.label, type: "choice", options: column.options || [], multiple: column.multiple }, row[column.key], cellX, top, cellWidth, height, true);
      } else await drawValue(page, row[column.key], column.type, cellX, top, cellWidth, height, 7);
      cellX += cellWidth;
    }
  }

  function estimateBlockHeight(block: HtmlFormBlock, width: number, sectionTitle?: string): number {
    if (block.type === "paragraph") return wrapText(block.text, font, 8.5, width - mm(2)).length * 11 + mm(4);
    if (block.type === "fields") return block.rows.reduce((sum, row) => sum + estimateFieldRowHeight(block, row, width) + mm(1), 0);
    if (block.type === "matrix") return (block.label ? mm(5) : 0) + mm(7.2) + block.items.reduce((sum, item) => sum + matrixRowHeight(item.label, width), 0) + mm(2);
    if (block.type === "choices") return mm(5) + optionHeight(block.field, width, values[block.field.key]) + mm(2);
    if (block.type === "textarea") return mm(5) + mm((block.lines || 4) * 4 + 7);
    if (block.type === "signatures") return mm(18) + mm(2);
    const rows = tableValues[block.key] || Array.from({ length: block.initialRows }, () => ({}));
    const widths = columnWidths(block, width);
    return (block.label && block.label.trim().toLowerCase() !== sectionTitle?.trim().toLowerCase() ? mm(5) : 0) + tableHeaderHeight(block) + rows.reduce((sum, row) => sum + tableRowHeight(block, row, widths), 0) + mm(2);
  }

  async function drawBlockAt(page: Page, block: HtmlFormBlock, sectionTitle: string | undefined, x: number, width: number, top: number): Promise<number> {
    if (block.type === "paragraph") {
      const lines = wrapText(block.text, font, 8.5, width - mm(2));
      drawTextBox(page, font, block.text, x + mm(1), top, width - mm(2), lines.length * 11 + mm(2), pageHeight, { size: 8.5, color: ink, padding: 0 });
      return top + lines.length * 11 + mm(3);
    }
    if (block.type === "fields") {
      let y = top;
      for (const row of block.rows) {
        const height = await drawFieldRow(block, row, y, width, x);
        y += height + mm(0.8);
      }
      return y + mm(1);
    }
    if (block.type === "matrix") {
      let y = top;
      if (block.label) {
        drawTextBox(page, font, block.label, x + mm(0.5), y, width - mm(1), mm(5), pageHeight, { size: 7.5, color: ink, bold: true, padding: 0.5, valign: "middle" });
        y += mm(5.2);
      }
      y += drawMatrixHeader(page, block, x, y, width);
      for (const item of block.items) {
        y += drawMatrixRowAt(page, block, item, x, y, width);
      }
      return y + mm(2);
    }
    if (block.type === "choices") {
      drawTextBox(page, font, block.field.label, x + mm(1), top, width - mm(2), mm(5), pageHeight, { size: 7.2, color: ink, bold: true, padding: 0.2 });
      drawOptions(page, block.field, values[block.field.key], x + mm(1), top + mm(5), width - mm(2), estimateBlockHeight(block, width));
      return top + estimateBlockHeight(block, width) + mm(1);
    }
    if (block.type === "textarea") {
      const field = block.field;
      const labelHeight = mm(5);
      const boxHeight = mm((block.lines || 4) * 4 + 7);
      drawTextBox(page, font, field.label, x + mm(1), top, width - mm(2), labelHeight, pageHeight, { size: 7.2, color: ink, bold: true, padding: 0.2 });
      rect(page, pageHeight, x, top + labelHeight, width, boxHeight, { border, borderWidth: 0.65 });
      await drawValue(page, values[field.key], "textarea", x + mm(1), top + labelHeight, width - mm(2), boxHeight, 8);
      return top + labelHeight + boxHeight + mm(2);
    }
    if (block.type === "signatures") {
      const gap = mm(0);
      const cellWidth = (width - gap * (block.fields.length - 1)) / block.fields.length;
      const height = mm(18);
      for (let index = 0; index < block.fields.length; index += 1) {
        const field = block.fields[index]!;
        const cellX = x + index * (cellWidth + gap);
        rect(page, pageHeight, cellX, top, cellWidth, height, { border, borderWidth: 0.6 });
        drawTextBox(page, font, field.label, cellX + mm(1), top + mm(0.5), cellWidth - mm(2), mm(4), pageHeight, { size: 6.8, color: ink, bold: true, padding: 0.2 });
        await drawValue(page, values[field.key], "signature", cellX + mm(1), top + mm(5), cellWidth - mm(2), mm(10), 8);
        line(page, pageHeight, cellX + mm(1), top + height - mm(1), cellX + cellWidth - mm(1), top + height - mm(1), border, 0.5);
      }
      return top + height + mm(2);
    }

    const tableLabel = block.label && block.label.trim().toLowerCase() !== sectionTitle?.trim().toLowerCase() ? block.label : "";
    let y = top;
    if (tableLabel) {
      drawTextBox(page, font, tableLabel, x + mm(0.5), y, width - mm(1), mm(5), pageHeight, { size: 7.5, color: ink, bold: true, padding: 0.5, valign: "middle" });
      y += mm(5.2);
    }
    const widths = columnWidths(block, width);
    const headerHeight = drawTableHeader(page, block, x, y, width);
    y += headerHeight;
    const rows = tableValues[block.key] || Array.from({ length: block.initialRows }, () => ({}));
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex] || {};
      const rowHeight = tableRowHeight(block, row, widths);
      if (y + rowHeight > contentBottom) {
        newPhysicalPage();
        y = cursorTop;
        if (sectionTitle) {
          drawSectionTitle(currentPage, sectionTitle, contentX, contentWidth, y, true);
          y += mm(7.2) + SECTION_GAP;
        }
        if (tableLabel || sectionTitle) {
          const continued = `${tableLabel || sectionTitle} (continued)`;
          drawTextBox(currentPage, font, continued, x, y, width, mm(5), pageHeight, { size: 7, color: muted, bold: true, padding: 0.4 });
          y += mm(5.2);
        }
        y += drawTableHeader(currentPage, block, x, y, width);
      }
      await drawTableRow(currentPage, block, row, rowIndex, x, y, widths, rowHeight);
      y += rowHeight;
    }
    return y + mm(2);
  }

  async function drawSection(section: HtmlFormSection, x = contentX, width = contentWidth, inSplit = false) {
    const sectionHeight = (section.title ? mm(7.2) + SECTION_GAP : 0) + section.blocks.reduce((sum, block) => sum + estimateBlockHeight(block, width, section.title) + mm(1), 0);
    if (!inSplit && cursorTop + Math.min(sectionHeight, mm(15)) > contentBottom) newPhysicalPage();
    if (section.title) {
      if (!inSplit && cursorTop + mm(8) > contentBottom) newPhysicalPage();
      drawSectionTitle(currentPage, section.title, x, width, cursorTop);
      cursorTop += mm(7.2) + SECTION_GAP;
    }
    for (const block of section.blocks) {
      const blockEstimate = estimateBlockHeight(block, width, section.title);
      if (!inSplit && block.type === "matrix") {
        let y = cursorTop;
        const labelHeight = block.label ? mm(5.2) : 0;
        const firstRowHeight = block.items.length ? matrixRowHeight(block.items[0]!.label, width) : 0;
        if (y + labelHeight + mm(7.2) + firstRowHeight > contentBottom) {
          newPhysicalPage();
          if (section.title) {
            drawSectionTitle(currentPage, section.title, x, width, cursorTop, true);
            cursorTop += mm(7.2) + SECTION_GAP;
          }
          y = cursorTop;
        }
        const drawMatrixLabel = () => {
          if (!block.label) return;
          drawTextBox(currentPage, font, block.label, x + mm(0.5), y, width - mm(1), mm(5), pageHeight, { size: 7.5, color: ink, bold: true, padding: 0.5, valign: "middle" });
          y += mm(5.2);
        };
        drawMatrixLabel();
        y += drawMatrixHeader(currentPage, block, x, y, width);
        for (const item of block.items) {
          const rowHeight = matrixRowHeight(item.label, width);
          if (y + rowHeight > contentBottom) {
            newPhysicalPage();
            y = cursorTop;
            if (section.title) {
              drawSectionTitle(currentPage, section.title, x, width, y, true);
              y += mm(7.2) + SECTION_GAP;
            }
            drawMatrixLabel();
            y += drawMatrixHeader(currentPage, block, x, y, width);
          }
          y += drawMatrixRowAt(currentPage, block, item, x, y, width);
        }
        cursorTop = y + mm(2);
        continue;
      }
      if (!inSplit && block.type === "table") {
        const rows = tableValues[block.key] || Array.from({ length: block.initialRows }, () => ({}));
        const widths = columnWidths(block, width);
        const header = tableHeaderHeight(block);
        const label = block.label && block.label.trim().toLowerCase() !== section.title?.trim().toLowerCase() ? mm(5.2) : 0;
        const firstRow = rows.length ? tableRowHeight(block, rows[0] || {}, widths) : 0;
        if (cursorTop + label + header + firstRow > contentBottom) {
          newPhysicalPage();
          if (section.title) {
            drawSectionTitle(currentPage, section.title, x, width, cursorTop, true);
            cursorTop += mm(7.2) + SECTION_GAP;
          }
        }
      }
      if (!inSplit && block.type !== "table" && cursorTop + blockEstimate > contentBottom) {
        newPhysicalPage();
        if (section.title) {
          drawSectionTitle(currentPage, section.title, x, width, cursorTop, true);
          cursorTop += mm(7.2) + SECTION_GAP;
        }
      }
      if (!inSplit && block.type === "fields") {
        for (const row of block.rows) {
          const rowHeight = estimateFieldRowHeight(block, row, width, x);
          if (cursorTop + rowHeight > contentBottom) {
            newPhysicalPage();
            if (section.title) {
              drawSectionTitle(currentPage, section.title, x, width, cursorTop, true);
              cursorTop += mm(7.2) + SECTION_GAP;
            }
          }
          cursorTop += await drawFieldRow(block, row, cursorTop, width, x) + mm(0.8);
        }
      } else {
        cursorTop = await drawBlockAt(currentPage, block, section.title, x, width, cursorTop);
      }
    }
    if (!inSplit) cursorTop += SECTION_GAP;
    return cursorTop;
  }

  function estimateSectionHeight(section: HtmlFormSection, width: number) {
    return (section.title ? mm(7.2) + SECTION_GAP : 0) + section.blocks.reduce((sum, block) => sum + estimateBlockHeight(block, width, section.title) + mm(1), 0);
  }

  async function drawSections(sections: HtmlFormSection[]) {
    for (let index = 0; index < sections.length;) {
      const current = sections[index]!;
      if (!current.split) {
        await drawSection(current);
        index += 1;
        continue;
      }
      const group: HtmlFormSection[] = [];
      while (index < sections.length && sections[index]!.split?.id === current.split.id) group.push(sections[index++]!);
      const columns = Array.from({ length: current.split.columns }, () => [] as HtmlFormSection[]);
      for (const section of group) if (section.split) columns[section.split.column]!.push(section);
      const columnWidths = current.split.widths.map((value) => contentWidth * value / 100);
      const estimatedHeight = Math.max(...columns.map((column, columnIndex) => column.reduce((sum, section) => sum + estimateSectionHeight(section, columnWidths[columnIndex]!), 0)));
      if (estimatedHeight > contentBottom - bodyStart) {
        for (const section of group) await drawSection({ ...section, split: undefined });
        continue;
      }
      if (cursorTop + estimatedHeight > contentBottom) newPhysicalPage();
      const startTop = cursorTop;
      const columnTops = columns.map(() => startTop);
      for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
        let localTop = startTop;
        const x = contentX + columnWidths.slice(0, columnIndex).reduce((sum, value) => sum + value, 0);
        for (const section of columns[columnIndex]!) {
          localTop = await drawSectionColumn(section, x, columnWidths[columnIndex]!, localTop);
        }
        columnTops[columnIndex] = localTop;
      }
      cursorTop = Math.max(...columnTops) + SECTION_GAP;
    }
  }

  async function drawSectionColumn(section: HtmlFormSection, x: number, width: number, top: number) {
    let y = top;
    if (section.title) {
      drawSectionTitle(currentPage, section.title, x, width, y);
      y += mm(7.2) + SECTION_GAP;
    }
    for (const block of section.blocks) y = await drawBlockAt(currentPage, block, section.title, x, width, y);
    return y + SECTION_GAP;
  }

  for (const schemaPage of layout.pages) {
    newPhysicalPage();
    if (layout.header?.layout === "custom" && layout.header.sections?.length) await drawSections(layout.header.sections);
    await drawSections(schemaPage.sections);
  }
  currentPage = pdf.getPages()[pdf.getPageCount() - 1]!;
  const evidence = photoEvidence.filter((photo) => typeof photo === "string" && photo.startsWith("data:image/"));
  if (evidence.length) {
    const headingHeight = mm(7.2);
    const gap = mm(3);
    const cardHeight = mm(88);
    const imageInset = mm(2);
    const imageHeight = cardHeight - mm(7);
    if (ensureSpace(headingHeight + gap + cardHeight)) cursorTop = PAGE_MARGIN_Y;
    drawSectionTitle(currentPage, "Photo evidence", contentX, contentWidth, cursorTop);
    cursorTop += headingHeight + gap;

    for (let index = 0; index < evidence.length; index += 2) {
      if (cursorTop + cardHeight > contentBottom) {
        newPhysicalPage();
        drawSectionTitle(currentPage, "Photo evidence", contentX, contentWidth, cursorTop, true);
        cursorTop += headingHeight + gap;
      }
      const count = Math.min(2, evidence.length - index);
      const columnGap = mm(4);
      const cardWidth = (contentWidth - columnGap) / 2;
      for (let column = 0; column < count; column += 1) {
        const photoIndex = index + column;
        const cardX = contentX + column * (cardWidth + columnGap);
        rect(currentPage, pageHeight, cardX, cursorTop, cardWidth, cardHeight, { border, borderWidth: 0.65 });
        drawTextBox(currentPage, font, `Photo ${photoIndex + 1}`, cardX + imageInset, cursorTop + mm(1), cardWidth - imageInset * 2, mm(5), pageHeight, { size: 7, color: ink, bold: true, padding: 0.5 });
        const decoded = textDataUrl(evidence[photoIndex]!);
        if (!decoded) throw new Error(`Photo evidence ${photoIndex + 1} could not be added to the PDF.`);
        let image = imageCache.get(evidence[photoIndex]!);
        if (!image) {
          image = decoded.mime === "image/png" ? await pdf.embedPng(decoded.bytes) : await pdf.embedJpg(decoded.bytes);
          imageCache.set(evidence[photoIndex]!, image);
        }
        const imageX = cardX + imageInset;
        const imageTop = cursorTop + mm(7);
        const imageWidth = cardWidth - imageInset * 2;
        const scale = Math.min(imageWidth / image.width, imageHeight / image.height);
        const drawWidth = image.width * scale;
        const drawHeight = image.height * scale;
        currentPage.drawImage(image, {
          x: imageX + (imageWidth - drawWidth) / 2,
          y: pageHeight - imageTop - (imageHeight + drawHeight) / 2,
          width: drawWidth,
          height: drawHeight,
        });
      }
      cursorTop += cardHeight + gap;
    }
  }
  addFooterNumbers();
  const bytes = await pdf.save();
  return new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
}
