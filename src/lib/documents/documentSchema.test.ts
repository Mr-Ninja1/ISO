import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateDocumentTemplate } from "@/lib/documents/documentSchema";
import { normalizePdfBox } from "@/lib/documents/pdfGeometry";

const validOverlay = {
  format: "document-v1" as const,
  version: 1 as const,
  title: "Incident Report",
  mode: "overlay" as const,
  source: {
    kind: "pdf" as const,
    storageKey: "tenant/template/source.pdf",
    fileName: "incident.pdf",
    sha256: "a".repeat(64),
    pages: [{ page: 1, widthPt: 595.28, heightPt: 841.89 }],
  },
  pages: [{ page: 1, widthPt: 595.28, heightPt: 841.89 }],
  fields: [{ id: "report_no", page: 1, type: "text" as const, label: "Report No.", box: [0.1, 0.1, 0.3, 0.15] as [number, number, number, number] }],
  tables: [{ id: "actions", page: 1, label: "Actions", box: [0.1, 0.3, 0.9, 0.6] as [number, number, number, number], columns: [{ id: "action", label: "Action", type: "text" as const, x: [0.1, 0.9] as [number, number] }], rows: 3 }],
};

describe("document-v1 validation", () => {
  it("accepts a static PDF overlay with normalized fields and fixed table rows", () => {
    assert.equal(validateDocumentTemplate(validOverlay).format, "document-v1");
  });

  it("rejects duplicate IDs across fields and tables", () => {
    const invalid = structuredClone(validOverlay);
    invalid.tables[0].id = invalid.fields[0].id;
    assert.throws(() => validateDocumentTemplate(invalid), /Duplicate id/);
  });

  it("rejects HTML and invalid coordinates in labels or boxes", () => {
    const invalid = structuredClone(validOverlay);
    invalid.fields[0].label = "<script>bad</script>";
    assert.throws(() => validateDocumentTemplate(invalid));
    const invalidBox = structuredClone(validOverlay);
    invalidBox.fields[0].box = [0.2, 0.2, 1.2, 0.3];
    assert.throws(() => validateDocumentTemplate(invalidBox));
  });

  it("rejects Add Row on a static overlay and allows it on a rebuilt HTML table", () => {
    const overlay = {
      ...validOverlay,
      tables: [{ ...validOverlay.tables[0], repeatable: true }],
    };
    assert.throws(() => validateDocumentTemplate(overlay), /Static PDF overlays cannot add rows/);
    const rebuild = { ...validOverlay, mode: "rebuild" as const, source: undefined, tables: [{ ...validOverlay.tables[0], repeatable: true }] };
    assert.equal(validateDocumentTemplate(rebuild).tables[0].repeatable, true);
  });
});

describe("PDF geometry coordinate conversion", () => {
  it("normalizes a PDF-origin box and rejects invalid bounds", () => {
    assert.deepEqual(normalizePdfBox([72, 72, 144, 144], 720, 720), [0.1, 0.1, 0.2, 0.2]);
    assert.equal(normalizePdfBox([20, 20, 20, 40], 100, 100), null);
    assert.deepEqual(normalizePdfBox([-10, -5, 50, 50], 100, 100), [0, 0, 0.5, 0.5]);
  });
});
