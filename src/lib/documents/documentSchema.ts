import { z } from "zod";
import type { DocumentTemplateV1, NormalizedBox } from "@/types/documentForms";
import { validateHtmlFormDocument } from "@/lib/documents/htmlFormSchema";

const safeText = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((value) => !/[<>]/.test(value), "HTML is not allowed in document text");

const normalizedBoxSchema = z
  .tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
  .refine(([x0, y0, x1, y1]) => x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1 && x1 > x0 && y1 > y0,
    "Box coordinates must be normalized to 0..1 with positive width and height");

const pageSchema = z.object({
  page: z.number().int().positive(),
  widthPt: z.number().finite().positive().max(20_000),
  heightPt: z.number().finite().positive().max(20_000),
}).strict();

const fieldSchema = z.object({
  id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  page: z.number().int().positive(),
  type: z.enum(["text", "textarea", "date", "time", "number", "temp", "checkbox", "choice", "yesno", "signature", "signatureOrText", "photo"]),
  label: safeText,
  box: normalizedBoxSchema,
  required: z.boolean().optional(),
  confidence: z.number().finite().min(0).max(1).optional(),
  options: z.array(z.object({
    id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
    label: safeText,
    box: normalizedBoxSchema,
  }).strict()).max(100).optional(),
  multiple: z.boolean().optional(),
}).strict().superRefine((field, ctx) => {
  if (field.type === "choice" && (!field.options || field.options.length === 0)) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "Choice fields need at least one option" });
  }
  if (field.type !== "choice" && field.options?.length) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "Only choice fields may have options" });
  }
});

const tableSchema = z.object({
  id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
  page: z.number().int().positive(),
  label: safeText,
  box: normalizedBoxSchema,
  columns: z.array(z.object({
    id: z.string().min(1).max(100).regex(/^[a-zA-Z0-9_-]+$/),
    label: safeText,
    type: z.enum(["text", "textarea", "date", "time", "number", "temp", "checkbox", "yesno", "signature", "signatureOrText"]),
    x: z.tuple([z.number().finite().min(0).max(1), z.number().finite().min(0).max(1)])
      .refine(([x0, x1]) => x1 > x0, "Column x1 must be greater than x0"),
  }).strict()).min(1).max(40),
  rows: z.number().int().min(1).max(500),
  repeatable: z.boolean().optional(),
  rowLabels: z.array(safeText).max(500).nullable().optional(),
}).strict();

const documentTemplateSchema = z.object({
  format: z.literal("document-v1"),
  version: z.literal(1),
  title: safeText,
  mode: z.enum(["overlay", "rebuild"]),
  meta: z.record(z.string(), z.unknown()).optional(),
  htmlForm: z.unknown().optional(),
  source: z.object({
    kind: z.enum(["pdf", "image"]),
    mimeType: z.enum(["application/pdf", "image/jpeg", "image/png"]).optional(),
    storageKey: z.string().min(1).max(512),
    fileName: safeText,
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    instructionHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    pages: z.array(pageSchema).min(1).max(100),
  }).strict().optional(),
  pages: z.array(pageSchema).min(1).max(100),
  fields: z.array(fieldSchema).max(400),
  tables: z.array(tableSchema).max(100),
}).strict().superRefine((template, ctx) => {
  if (template.htmlForm !== undefined) {
    try {
      validateHtmlFormDocument(template.htmlForm);
    } catch (error) {
      ctx.addIssue({ code: "custom", path: ["htmlForm"], message: error instanceof Error ? error.message : "Invalid rebuilt HTML form layout" });
    }
  }
  if (template.mode === "overlay" && !template.source) {
    ctx.addIssue({ code: "custom", path: ["source"], message: "Overlay templates require their original PDF" });
  }
  const pages = new Set(template.pages.map((page) => page.page));
  if (pages.size !== template.pages.length) {
    ctx.addIssue({ code: "custom", path: ["pages"], message: "Page numbers must be unique" });
  }
  if (template.source && template.source.pages.length !== template.pages.length) {
    ctx.addIssue({ code: "custom", path: ["source", "pages"], message: "Source and template page lists must match" });
  }
  const ids = new Set<string>();
  const addId = (id: string, path: (string | number)[]) => {
    if (ids.has(id)) ctx.addIssue({ code: "custom", path, message: `Duplicate id: ${id}` });
    ids.add(id);
  };
  template.fields.forEach((field, index) => {
    addId(field.id, ["fields", index, "id"]);
    if (!pages.has(field.page)) ctx.addIssue({ code: "custom", path: ["fields", index, "page"], message: "Field refers to an unknown page" });
    field.options?.forEach((option, optionIndex) => addId(option.id, ["fields", index, "options", optionIndex, "id"]));
  });
  template.tables.forEach((table, index) => {
    addId(table.id, ["tables", index, "id"]);
    if (!pages.has(table.page)) ctx.addIssue({ code: "custom", path: ["tables", index, "page"], message: "Table refers to an unknown page" });
    if (table.rows * table.columns.length > 10_000) {
      ctx.addIssue({ code: "custom", path: ["tables", index], message: "Expanded table exceeds the supported row-by-column cell count" });
    }
    table.columns.forEach((column, columnIndex) => addId(column.id, ["tables", index, "columns", columnIndex, "id"]));
    table.columns.forEach((column, columnIndex) => {
      if (column.x[0] < table.box[0] - 0.002 || column.x[1] > table.box[2] + 0.002) {
        ctx.addIssue({ code: "custom", path: ["tables", index, "columns", columnIndex, "x"], message: "Table column range must stay within the detected table grid" });
      }
    });
    if (table.rowLabels && table.rowLabels.length > table.rows) {
      ctx.addIssue({ code: "custom", path: ["tables", index, "rowLabels"], message: "There cannot be more row labels than printed rows" });
    }
    if (template.mode === "overlay" && table.repeatable) {
      ctx.addIssue({ code: "custom", path: ["tables", index, "repeatable"], message: "Static PDF overlays cannot add rows" });
    }
  });
});

export function validateDocumentTemplate(value: unknown): DocumentTemplateV1 {
  return documentTemplateSchema.parse(value) as DocumentTemplateV1;
}

export function safeNormalizedBox(value: unknown): NormalizedBox | null {
  const parsed = normalizedBoxSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
