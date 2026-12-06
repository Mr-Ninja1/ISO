import type { DocumentField, DocumentTemplateV1, NormalizedBox } from "@/types/documentForms";

export type DocumentPdfResult = { bytes: Uint8Array; warnings: string[] };

function toPdfRect(box: NormalizedBox, width: number, height: number) {
  return {
    x: box[0] * width,
    y: height - box[3] * height,
    width: (box[2] - box[0]) * width,
    height: (box[3] - box[1]) * height,
  };
}

function checkMark(page: import("pdf-lib").PDFPage, box: NormalizedBox, pageWidth: number, pageHeight: number, color: import("pdf-lib").Color) {
  const rect = toPdfRect(box, pageWidth, pageHeight);
  const left = rect.x + rect.width * 0.16;
  const middleX = rect.x + rect.width * 0.43;
  const right = rect.x + rect.width * 0.84;
  const bottom = rect.y + rect.height * 0.24;
  const middleY = rect.y + rect.height * 0.48;
  const top = rect.y + rect.height * 0.8;
  page.drawLine({ start: { x: left, y: middleY }, end: { x: middleX, y: bottom }, thickness: Math.max(1, rect.height * 0.1), color });
  page.drawLine({ start: { x: middleX, y: bottom }, end: { x: right, y: top }, thickness: Math.max(1, rect.height * 0.1), color });
}

function crossMark(page: import("pdf-lib").PDFPage, box: NormalizedBox, pageWidth: number, pageHeight: number, color: import("pdf-lib").Color) {
  const rect = toPdfRect(box, pageWidth, pageHeight);
  const insetX = rect.width * 0.2;
  const insetY = rect.height * 0.2;
  const thickness = Math.max(1, Math.min(rect.width, rect.height) * 0.1);
  page.drawLine({ start: { x: rect.x + insetX, y: rect.y + insetY }, end: { x: rect.x + rect.width - insetX, y: rect.y + rect.height - insetY }, thickness, color });
  page.drawLine({ start: { x: rect.x + insetX, y: rect.y + rect.height - insetY }, end: { x: rect.x + rect.width - insetX, y: rect.y + insetY }, thickness, color });
}

function drawCheckboxMark(page: import("pdf-lib").PDFPage, value: unknown, box: NormalizedBox, width: number, height: number, color: import("pdf-lib").Color) {
  if (value === "cross") crossMark(page, box, width, height, color);
  else if (value === true || value === "true" || value === "on" || value === "check") checkMark(page, box, width, height, color);
}

function erasePrintedCheckbox(page: import("pdf-lib").PDFPage, box: NormalizedBox, width: number, height: number, white: import("pdf-lib").Color) {
  page.drawRectangle({ ...toPdfRect(box, width, height), color: white, borderWidth: 0 });
}

function tableCheckboxMarkBox(cell: NormalizedBox): NormalizedBox {
  const cellWidth = cell[2] - cell[0];
  const cellHeight = cell[3] - cell[1];
  const markWidth = Math.min(cellWidth * 0.4, cellHeight * 0.48);
  const markHeight = Math.min(cellHeight * 0.52, cellWidth * 0.4);
  const centerX = (cell[0] + cell[2]) / 2;
  const centerY = (cell[1] + cell[3]) / 2;
  return [centerX - markWidth / 2, centerY - markHeight / 2, centerX + markWidth / 2, centerY + markHeight / 2];
}

function wrapText(text: string, font: import("pdf-lib").PDFFont, size: number, maxWidth: number) {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (line && font.widthOfTextAtSize(next, size) > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line || !paragraph) lines.push(line);
  }
  return lines;
}

function decodeDataUrl(value: string) {
  const match = value.match(/^data:(image\/(?:png|jpeg));base64,([a-z0-9+/=]+)$/i);
  if (!match) return null;
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { mimeType: match[1]!.toLowerCase(), bytes };
}

function fieldValueText(field: DocumentField, value: unknown) {
  if (value == null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field.type === "choice" && field.options) {
    const selected = Array.isArray(value) ? value : [value];
    return field.options.filter((option) => selected.includes(option.id) || selected.some((item) => item && typeof item === "object" && "id" in item && item.id === option.id)).map((option) => option.label).join(", ");
  }
  return String(value);
}

export async function stampDocumentPdf(
  template: DocumentTemplateV1,
  sourceBytes: Uint8Array,
  values: Record<string, unknown>,
  tableValues: Record<string, Array<Record<string, unknown>>>,
  options: { fontBytes?: Uint8Array } = {},
): Promise<DocumentPdfResult> {
  const { PDFDocument, rgb } = await import("pdf-lib");
  const fontkitImport = await import("@pdf-lib/fontkit");
  const fontkit = fontkitImport.default;
  const pdf = await PDFDocument.load(sourceBytes.slice());
  pdf.registerFontkit(fontkit);
  let fontBytes = options.fontBytes;
  if (!fontBytes) {
    const fontResponse = await fetch("/fonts/NotoSans-Regular.ttf");
    if (!fontResponse.ok) throw new Error("Could not load the embedded Unicode font for PDF export.");
    fontBytes = new Uint8Array(await fontResponse.arrayBuffer());
  }
  const font = await pdf.embedFont(fontBytes, { subset: true });
  const ink = rgb(0.015, 0.035, 0.09);
  const white = rgb(1, 1, 1);
  const warnings: string[] = [];
  const pages = pdf.getPages();
  const drawTextInBox = (label: string, raw: unknown, box: NormalizedBox, pageIndex: number, key: string) => {
    const value = fieldValueText({ id: key, type: "text", page: pageIndex + 1, label, box } as DocumentField, raw).trim();
    if (!value) return;
    const page = pages[pageIndex];
    if (!page) return;
    const { width: pageWidth, height: pageHeight } = page.getSize();
    const rect = toPdfRect(box, pageWidth, pageHeight);
    const maxWidth = Math.max(1, rect.width - 4);
    const maxHeight = Math.max(1, rect.height - 2);
    let fontSize = Math.max(7, Math.min(12, maxHeight * 0.68));
    while (fontSize > 7 && font.widthOfTextAtSize(value, fontSize) > maxWidth) fontSize -= 0.5;
    const lines = wrapText(value, font, fontSize, maxWidth);
    const lineHeight = fontSize * 1.12;
    const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight));
    if (lines.length > maxLines || font.widthOfTextAtSize(value, 7) > maxWidth) {
      warnings.push(`${label}: text does not fit its printed box.`);
      page.drawText("!", { x: rect.x + rect.width - 6, y: rect.y + rect.height - 9, size: 8, font, color: rgb(0.8, 0.1, 0.1) });
    }
    const visibleLines = lines.slice(0, maxLines);
    for (let lineIndex = 0; lineIndex < visibleLines.length; lineIndex += 1) {
      page.drawText(visibleLines[lineIndex]!, {
        x: rect.x + 2,
        y: rect.y + rect.height - fontSize - 1 - lineIndex * lineHeight,
        size: fontSize,
        font,
        maxWidth,
        color: rgb(0.05, 0.15, 0.45),
      });
    }
  };

  for (const field of template.fields) {
    const pageIndex = field.page - 1;
    const page = pages[pageIndex];
    if (!page) continue;
    const pageSize = page.getSize();
    const value = values[field.id];
    if (field.type === "checkbox" || field.type === "yesno") {
      const checked = field.type === "checkbox" ? value !== false && value != null && value !== "" : /^(yes|true|1)$/i.test(String(value ?? ""));
      if (field.type === "checkbox") {
        erasePrintedCheckbox(page, field.box, pageSize.width, pageSize.height, white);
        drawCheckboxMark(page, value, field.box, pageSize.width, pageSize.height, ink);
      }
      else if (checked) checkMark(page, field.box, pageSize.width, pageSize.height, ink);
      else if (field.type === "yesno" && value) drawTextInBox(field.label, value, field.box, pageIndex, field.id);
      continue;
    }
    if (field.type === "choice" && field.options) {
      const selected = Array.isArray(value) ? value : value == null ? [] : [value];
      for (const option of field.options) {
        const optionWidth = option.box[2] - option.box[0];
        const optionHeight = option.box[3] - option.box[1];
        const tinyCheckbox = optionWidth <= 0.045 && optionHeight <= 0.045;
        if (tinyCheckbox) erasePrintedCheckbox(page, option.box, pageSize.width, pageSize.height, white);
        const markedOption = selected.find((item) => item && typeof item === "object" && "id" in item && item.id === option.id) as { id: string; mark?: unknown } | undefined;
        if (markedOption) drawCheckboxMark(page, markedOption.mark, option.box, pageSize.width, pageSize.height, ink);
        else if (selected.includes(option.id) || selected.includes(option.label)) checkMark(page, option.box, pageSize.width, pageSize.height, ink);
      }
      continue;
    }
    if ((field.type === "photo" || field.type === "signature" || field.type === "signatureOrText") && typeof value === "string" && value.startsWith("data:image/")) {
      const decoded = decodeDataUrl(value);
      if (!decoded) {
        warnings.push(`${field.label}: unsupported image format.`);
        continue;
      }
      const image = decoded.mimeType === "image/png" ? await pdf.embedPng(decoded.bytes) : await pdf.embedJpg(decoded.bytes);
      const target = toPdfRect(field.box, pageSize.width, pageSize.height);
      page.drawImage(image, target);
      continue;
    }
    drawTextInBox(field.label, value, field.box, pageIndex, field.id);
  }

  for (const table of template.tables) {
    const pageIndex = table.page - 1;
    const page = pages[pageIndex];
    if (!page) continue;
    const { width: pageWidth, height: pageHeight } = page.getSize();
    const rows = tableValues[table.id] || [];
    const rowHeight = (table.box[3] - table.box[1]) / table.rows;
    for (let rowIndex = 0; rowIndex < Math.min(table.rows, rows.length); rowIndex += 1) {
      const row = rows[rowIndex] || {};
      for (const column of table.columns) {
        const cellBox: NormalizedBox = [column.x[0], table.box[1] + rowIndex * rowHeight, column.x[1], table.box[1] + (rowIndex + 1) * rowHeight];
        const value = row[column.id];
        if (column.type === "checkbox") {
          const markBox = tableCheckboxMarkBox(cellBox);
          erasePrintedCheckbox(page, markBox, pageWidth, pageHeight, white);
          drawCheckboxMark(page, value, markBox, pageWidth, pageHeight, ink);
        } else if ((column.type === "signature" || column.type === "signatureOrText") && typeof value === "string" && value.startsWith("data:image/")) {
          const decoded = decodeDataUrl(value);
          if (!decoded) {
            warnings.push(`${column.label}: unsupported image format.`);
            continue;
          }
          const image = decoded.mimeType === "image/png" ? await pdf.embedPng(decoded.bytes) : await pdf.embedJpg(decoded.bytes);
          page.drawImage(image, toPdfRect(cellBox, pageWidth, pageHeight));
        } else {
          drawTextInBox(column.label, value, cellBox, pageIndex, `${table.id}.${rowIndex}.${column.id}`);
        }
      }
    }
  }

  return { bytes: await pdf.save(), warnings };
}
