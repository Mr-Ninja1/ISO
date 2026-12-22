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
  output.style.cssText = `display:block;width:${width};min-width:0;max-width:100%;min-height:1.2em;white-space:pre-wrap;overflow-wrap:anywhere;vertical-align:middle;text-align:${alignment || "start"};border:0;background:transparent`;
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
    table { max-width: 100%; border-collapse: collapse; }
    img { max-width: 100%; }
    @media print { a { color: inherit; text-decoration: none; } }
  `;
  doc.head.append(style);
  doc.title = template.title;
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

export async function generateNativeHtmlDocumentPdf(html: string, title: string, orientation: "portrait" | "landscape") {
  const { PdfGenerator } = await import("@capgo/capacitor-pdf-generator");
  const result = await PdfGenerator.fromData({ data: html, documentSize: "A4", orientation, type: "base64", fileName: `${title || "completed-form"}.pdf` });
  if (result.type !== "base64" || !result.base64) throw new Error("The app could not create a PDF on this device.");
  const binary = atob(result.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: "application/pdf" });
}

export function printHtmlDocumentOffline(html: string) {
  const frame = document.createElement("iframe");
  frame.title = "Print completed form";
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0";
  frame.srcdoc = html;
  document.body.append(frame);
  frame.onload = () => {
    const printWindow = frame.contentWindow;
    if (!printWindow) {
      frame.remove();
      throw new Error("The browser could not open the print view.");
    }
    const images = Array.from(frame.contentDocument?.images || []);
    void Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(() => {
      printWindow.focus();
      printWindow.print();
      printWindow.addEventListener("afterprint", () => frame.remove(), { once: true });
    });
  };
}
