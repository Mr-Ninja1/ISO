import type { HtmlDocumentField, HtmlDocumentTemplateV1 } from "@/types/htmlDocument";

type FieldValues = Record<string, unknown>;

function isDataImage(value: unknown): value is string {
  return typeof value === "string" && /^data:image\/(?:png|jpeg|webp);base64,/i.test(value);
}

function textValue(value: unknown) {
  if (value == null || typeof value === "boolean") return "";
  return String(value);
}

function makeValueNode(doc: Document, control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, field: HtmlDocumentField, value: unknown) {
  const imageValue = isDataImage(value);
  if ((field.type === "signature" || field.type === "photo") && imageValue) {
    const image = doc.createElement("img");
    image.src = value;
    image.alt = field.type === "signature" ? "Signature" : field.label;
    image.style.cssText = "display:inline-block;max-width:100%;max-height:24mm;object-fit:contain;vertical-align:middle;border:0";
    return image;
  }

  if (control instanceof HTMLInputElement && control.type === "checkbox") {
    const box = doc.createElement("span");
    const checked = value === true || value === "true" || value === "on";
    box.textContent = checked ? "☑" : "□";
    box.setAttribute("aria-label", checked ? "Checked" : "Not checked");
    box.style.cssText = "display:inline-flex;align-items:center;justify-content:center;min-width:1em;min-height:1em;font-family:Arial,sans-serif;font-size:1em;line-height:1;vertical-align:middle";
    return box;
  }

  const output = doc.createElement("span");
  output.className = control.className;
  output.textContent = control instanceof HTMLSelectElement
    ? (control.selectedOptions[0]?.textContent || textValue(value))
    : textValue(value);
  const alignment = control.style.textAlign;
  const width = control.style.width || "100%";
  output.style.cssText = `display:flex;width:${width};min-width:0;max-width:100%;min-height:1.2em;line-height:1.25;align-items:center;white-space:pre-wrap;overflow-wrap:anywhere;vertical-align:middle;text-align:${alignment || "start"};border:0;background:transparent`;
  if (field.type === "textarea" || control instanceof HTMLTextAreaElement) {
    output.style.display = "block";
  }
  return output;
}

/** Create one print document without mutating the saved template or user's live form. */
export function buildPrintHtml(
  template: HtmlDocumentTemplateV1,
  answers: FieldValues,
  orientation: "portrait" | "landscape" = template.orientation,
  photoEvidence: string[] = [],
) {
  const doc = new DOMParser().parseFromString(template.html, "text/html");
  const fields = new Map(template.fields.map((field) => [field.id, field]));
  const controls = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("[data-field]"));
  for (const control of controls) {
    const id = control.getAttribute("data-field");
    if (!id) continue;
    const field = fields.get(id);
    if (!field) continue;
    const type = control instanceof HTMLInputElement ? control.type : "";
    const value = Object.prototype.hasOwnProperty.call(answers, id) ? answers[id] : type === "checkbox" ? false : "";
    control.replaceWith(makeValueNode(doc, control, field, value));
  }

  if (photoEvidence.length) {
    const section = doc.createElement("section");
    section.style.cssText = "break-before:page;page-break-before:always;padding:4mm 0;font-family:Arial,sans-serif;color:#172033;background:#fff";
    const heading = doc.createElement("h2");
    heading.textContent = "Photo evidence";
    heading.style.cssText = "margin:0 0 5mm;font-size:16pt";
    section.append(heading);
    for (const [index, photo] of photoEvidence.entries()) {
      if (!isDataImage(photo)) continue;
      const figure = doc.createElement("figure");
      figure.style.cssText = "margin:0 0 6mm;break-inside:avoid;page-break-inside:avoid";
      const image = doc.createElement("img");
      image.src = photo;
      image.alt = `Photo evidence ${index + 1}`;
      image.style.cssText = "display:block;max-width:100%;max-height:230mm;object-fit:contain";
      const caption = doc.createElement("figcaption");
      caption.textContent = `Photo ${index + 1}`;
      caption.style.cssText = "margin-top:2mm;font-size:9pt;color:#475569";
      figure.append(image, caption);
      section.append(figure);
    }
    doc.body.append(section);
  }

  const style = doc.createElement("style");
  style.textContent = `
    @page { size: A4 ${orientation}; margin: 10mm; }
    html, body { margin: 0 !important; padding: 0 !important; width: auto !important; min-width: 0 !important; height: auto !important; background: #fff !important; }
    body { color-adjust: exact; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    *, *::before, *::after { box-sizing: border-box; }
    input, textarea, select { border: 0 !important; outline: 0 !important; box-shadow: none !important; background: transparent !important; color: inherit !important; padding: 0 !important; margin: 0 !important; font: inherit !important; }
    tr, th, td, img, figure { break-inside: avoid; page-break-inside: avoid; }
    thead { display: table-header-group; }
    tfoot { display: table-footer-group; }
    table { max-width: 100%; border-collapse: collapse !important; border-spacing: 0 !important; table-layout: fixed !important; }
    th, td { box-sizing: border-box !important; border: 1px solid #94a3b8 !important; overflow: visible; overflow-wrap: anywhere; }
    .html-form-table tbody tr, .html-form-matrix tbody tr { min-height: 8.5mm; }
    .html-form-table tbody th, .html-form-table tbody td, .html-form-matrix tbody th, .html-form-matrix tbody td {
      height: 8.5mm;
      min-height: 8.5mm;
      padding: 2mm 1.5mm;
      vertical-align: middle !important;
    }
    .html-form-table thead th, .html-form-matrix thead th { height: 8mm; vertical-align: middle !important; }
    .html-form-field-row { min-height: 12mm; }
    .html-form-cell { min-height: 12mm; display: flex; flex-direction: column; justify-content: center; }
    .html-form-page { box-shadow: none !important; break-after: auto; page-break-after: auto; }
    img { max-width: 100%; }
    @media print { a { color: inherit; text-decoration: none; } }
  `;
  doc.head.append(style);
  doc.title = template.title;
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

/** Capture a saved HTML form at its selected A4 width and embed the screenshot in a PDF. */
export async function generateHtmlDocumentScreenshotPdf(
  html: string,
  title: string,
  orientation: "portrait" | "landscape",
) {
  const pageWidthMm = orientation === "landscape" ? 297 : 210;
  const pageHeightMm = orientation === "landscape" ? 210 : 297;
  const pageWidthPx = Math.round(pageWidthMm * 96 / 25.4);
  const pageHeightPx = Math.round(pageWidthPx * pageHeightMm / pageWidthMm);
  const frame = document.createElement("iframe");
  frame.title = "Prepare form PDF";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = `position:fixed;left:-20000px;top:0;width:${pageWidthPx}px;height:1000px;border:0;pointer-events:none`;

  try {
    const loaded = new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("The document took too long to prepare for PDF export.")), 15_000);
      frame.onload = () => { window.clearTimeout(timeout); resolve(); };
      frame.onerror = () => { window.clearTimeout(timeout); reject(new Error("The saved document could not be prepared for PDF export.")); };
    });
    frame.srcdoc = html;
    document.body.append(frame);
    await loaded;

    const frameDocument = frame.contentDocument;
    if (!frameDocument?.body) throw new Error("The saved document could not be read for PDF export.");
    frameDocument.documentElement.style.cssText += `;width:${pageWidthPx}px;max-width:none;overflow:visible`;
    frameDocument.body.style.cssText += `;width:${pageWidthPx}px;max-width:none;min-width:0;overflow:visible;background:#fff`;
    await frameDocument.fonts?.ready;
    await Promise.all(Array.from(frameDocument.images).map((image) => image.decode().catch(() => undefined)));

    const [{ default: html2canvas }, { default: jsPDF }] = await Promise.all([
      import("html2canvas"),
      import("jspdf"),
    ]);

    const pdf = new jsPDF({ orientation, unit: "mm", format: "a4", compress: true });
    const pageElements = Array.from(frameDocument.querySelectorAll<HTMLElement>(".html-form-page"));
    const targets = pageElements.length ? pageElements : [frameDocument.body];
    if (targets.length > 20) throw new Error("This document has too many pages to export safely.");

    for (let pageIndex = 0; pageIndex < targets.length; pageIndex += 1) {
      const target = targets[pageIndex];
      const targetWidth = Math.max(target.scrollWidth, target.getBoundingClientRect().width);
      const targetHeight = Math.max(target.scrollHeight, target.getBoundingClientRect().height);
      if (!targetWidth || !targetHeight || targetWidth > 12_000 || targetHeight > 12_000) throw new Error("This document page is too large to capture as a PDF.");
      const targetScale = Math.min(2, 16_000 / Math.max(targetWidth, targetHeight));
      const canvas = await html2canvas(target, {
        backgroundColor: "#ffffff",
        scale: targetScale,
        width: targetWidth,
        height: targetHeight,
        windowWidth: targetWidth,
        windowHeight: targetHeight,
        useCORS: true,
        logging: false,
        scrollX: 0,
        scrollY: 0,
      });
      if (!canvas.width || !canvas.height) throw new Error("PDF capture produced an empty document image.");
      if (pageIndex > 0) pdf.addPage("a4", orientation);
      const renderedWidthMm = canvas.width / targetScale * (25.4 / 96);
      const renderedHeightMm = canvas.height / targetScale * (25.4 / 96);
      const scaleToFit = Math.min(pageWidthMm / renderedWidthMm, pageHeightMm / renderedHeightMm);
      const fitWidthMm = renderedWidthMm * scaleToFit;
      const fitHeightMm = renderedHeightMm * scaleToFit;
      const offsetX = (pageWidthMm - fitWidthMm) / 2;
      const offsetY = (pageHeightMm - fitHeightMm) / 2;
      pdf.addImage(
        canvas.toDataURL("image/png"),
        "PNG",
        offsetX,
        offsetY,
        fitWidthMm,
        fitHeightMm,
        undefined,
        "FAST",
      );
    }
    pdf.setProperties({ title: title || "Completed form" });
    return pdf.output("blob") as Blob;
  } finally {
    frame.remove();
  }
}
