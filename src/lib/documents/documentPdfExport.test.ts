import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { stampDocumentPdf } from "@/lib/documents/documentPdfExport";
import type { DocumentTemplateV1 } from "@/types/documentForms";

describe("stamped PDF export", () => {
  it("writes mapped values into the uploaded PDF without changing page count", async () => {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const sourceDocument = await PDFDocument.create();
    const sourcePage = sourceDocument.addPage([595.28, 841.89]);
    const sourceFont = await sourceDocument.embedFont(StandardFonts.Helvetica);
    sourcePage.drawText("Incident Report", { x: 42, y: 790, size: 16, font: sourceFont });
    const source = new Uint8Array(await sourceDocument.save());
    const fontBytes = new Uint8Array(await readFile(resolve(process.cwd(), "public/fonts/NotoSans-Regular.ttf")));
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const original = await pdfjs.getDocument({ data: source.slice() }).promise;
    const viewport = (await original.getPage(1)).getViewport({ scale: 1 });
    const template: DocumentTemplateV1 = {
      format: "document-v1",
      version: 1,
      title: "Incident Report",
      mode: "overlay",
      source: {
        kind: "pdf",
        storageKey: "pending",
        fileName: "QF-HSE-05_Incident_Report_BLANK.pdf",
        sha256: createHash("sha256").update(source).digest("hex"),
        pages: [{ page: 1, widthPt: viewport.width, heightPt: viewport.height }],
      },
      pages: [{ page: 1, widthPt: viewport.width, heightPt: viewport.height }],
      fields: [
        { id: "report_no", page: 1, type: "text", label: "Report No.", box: [0.2, 0.145, 0.4, 0.17] },
        { id: "injury", page: 1, type: "checkbox", label: "Injury", box: [0.1, 0.205, 0.12, 0.225] },
      ],
      tables: [],
    };
    const expectedText = "TEST \u2013 \u0391\u03b8\u03ae\u03bd\u03b1";
    const result = await stampDocumentPdf(template, source, { report_no: expectedText, injury: true }, {}, { fontBytes });
    const stamped = await pdfjs.getDocument({ data: result.bytes.slice() }).promise;
    const text = await stamped.getPage(1).then((page) => page.getTextContent());
    const allText = text.items.map((item) => "str" in item ? item.str : "").join(" ");
    assert.equal(stamped.numPages, original.numPages);
    assert.ok(allText.includes(expectedText));
    assert.deepEqual(result.warnings, []);
    await original.destroy();
    await stamped.destroy();
  });
});
