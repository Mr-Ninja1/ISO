import type { HtmlFormDocument } from "@/types/htmlForm";

export type NormalizedBox = [x0: number, y0: number, x1: number, y1: number];

export type DocumentFieldType =
  | "text"
  | "textarea"
  | "date"
  | "time"
  | "number"
  | "temp"
  | "checkbox"
  | "choice"
  | "yesno"
  | "signature"
  | "signatureOrText"
  | "photo";

export type DocumentPage = {
  page: number;
  widthPt: number;
  heightPt: number;
};

export type DocumentSource = {
  kind: "pdf" | "image";
  mimeType?: "application/pdf" | "image/jpeg" | "image/png";
  storageKey: string;
  fileName: string;
  sha256: string;
  instructionHash?: string;
  pages: DocumentPage[];
};

export type DocumentField = {
  id: string;
  page: number;
  type: DocumentFieldType;
  label: string;
  box: NormalizedBox;
  required?: boolean;
  confidence?: number;
  options?: Array<{ id: string; label: string; box: NormalizedBox }>;
  multiple?: boolean;
};

export type DocumentTableColumn = {
  id: string;
  label: string;
  type: Exclude<DocumentFieldType, "choice" | "photo">;
  x: [x0: number, x1: number];
};

export type DocumentTable = {
  id: string;
  page: number;
  label: string;
  box: NormalizedBox;
  columns: DocumentTableColumn[];
  /** Printed row count for a PDF overlay; rebuilt HTML tables may grow. */
  rows: number;
  repeatable?: boolean;
  rowLabels?: string[] | null;
};

/**
 * Versioned document template. Overlay mode keeps the uploaded PDF static.
 * Rebuild mode describes app-rendered HTML and can opt into repeatable tables.
 */
export type DocumentTemplateV1 = {
  format: "document-v1";
  version: 1;
  title: string;
  mode: "overlay" | "rebuild";
  meta?: Record<string, unknown>;
  htmlForm?: HtmlFormDocument;
  source?: DocumentSource;
  pages: DocumentPage[];
  fields: DocumentField[];
  tables: DocumentTable[];
};

export function isDocumentTemplate(value: unknown): value is DocumentTemplateV1 {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as { format?: unknown }).format === "document-v1",
  );
}
