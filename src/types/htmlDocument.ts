export type HtmlDocumentField = {
  id: string;
  type: "text" | "textarea" | "number" | "date" | "time" | "checkbox" | "signature" | "choice" | "photo";
  label: string;
  required: boolean;
};

/** Separate renderer contract for AI-created, source-faithful HTML forms. */
export type HtmlDocumentTemplateV1 = {
  format: "html-document-v1";
  version: 1;
  title: string;
  orientation: "portrait" | "landscape";
  html: string;
  fields: HtmlDocumentField[];
  meta?: Record<string, unknown>;
};

export function isHtmlDocumentTemplate(value: unknown): value is HtmlDocumentTemplateV1 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as Partial<HtmlDocumentTemplateV1>;
  return candidate.format === "html-document-v1"
    && candidate.version === 1
    && typeof candidate.title === "string"
    && typeof candidate.html === "string"
    && (candidate.orientation === "portrait" || candidate.orientation === "landscape")
    && Array.isArray(candidate.fields);
}
