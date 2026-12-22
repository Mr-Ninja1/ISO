import { z } from "zod";
import type { HtmlFormDocument, HtmlFormField } from "@/types/htmlForm";

// These strings are rendered as React text nodes, never injected as HTML. Keep
// comparison operators intact because many form limits use labels like "CO < 25 ppm".
const safeLabel = z.string().trim().min(1).max(500);
const requiredLabel = (fallback: string) => z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? fallback : value,
  safeLabel,
);
const optionalLabel = z.preprocess(
  (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
  safeLabel.optional(),
);
const keySchema = z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/);
const fieldType = z.enum(["text", "textarea", "date", "time", "number", "temp", "checkbox", "choice", "signature"]);

const htmlFieldSchema = z.object({
  key: keySchema,
  label: requiredLabel("Field"),
  type: fieldType,
  required: z.boolean().optional(),
  placeholder: z.string().max(120).optional(),
    options: z.array(requiredLabel("Option")).max(30).optional(),
  multiple: z.boolean().optional(),
  span: z.number().int().min(1).max(20).optional(),
}).strict().superRefine((field, ctx) => {
  if (field.type === "choice" && !field.options?.length) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "Choice fields require options." });
  }
});

const blockSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("fields"),
    columns: z.number().int().min(1).max(20),
    rows: z.array(z.array(z.union([
      htmlFieldSchema,
      z.object({ type: z.literal("static"), key: keySchema.optional(), label: requiredLabel("Label"), span: z.number().int().min(1).max(20).optional() }).strict(),
    ])).min(1).max(20)).min(1).max(40),
  }).strict(),
  z.object({
    type: z.literal("matrix"),
    label: optionalLabel,
    options: z.array(requiredLabel("Option")).min(2).max(20),
    multiple: z.boolean().optional(),
    items: z.array(z.object({ key: keySchema, label: requiredLabel("Question") }).strict()).min(1).max(100),
  }).strict(),
  z.object({ type: z.literal("choices"), field: htmlFieldSchema }).strict()
    .refine((block) => block.field.type === "choice" || block.field.type === "checkbox", "Choice groups need a choice or checkbox field."),
  z.object({ type: z.literal("textarea"), field: htmlFieldSchema, lines: z.number().int().min(2).max(12).optional() }).strict()
    .refine((block) => block.field.type === "textarea", "Text areas need a textarea field."),
  z.object({
    type: z.literal("table"),
    key: keySchema,
    label: optionalLabel,
    headerGroups: z.array(z.object({ label: requiredLabel("Group"), span: z.number().int().min(1).max(20), rowSpan: z.union([z.literal(1), z.literal(2)]).optional() }).strict()).min(1).max(20).optional(),
    rowLabels: z.array(z.string().trim().max(500)).min(1).max(50).optional(),
    columns: z.array(z.object({
      key: keySchema,
      label: requiredLabel("Column"),
      type: fieldType,
      width: z.number().int().min(4).max(80).optional(),
      group: optionalLabel,
      options: z.array(requiredLabel("Option")).max(30).optional(),
      multiple: z.boolean().optional(),
    }).strict().superRefine((column, ctx) => {
      if (column.type === "choice" && !column.options?.length) {
        ctx.addIssue({ code: "custom", path: ["options"], message: "Choice table columns need options." });
      }
    })).min(1).max(20),
    initialRows: z.number().int().min(1).max(50),
    dynamicRows: z.boolean(),
  }).strict().superRefine((block, ctx) => {
    if (block.rowLabels && block.rowLabels.length !== block.initialRows) {
      ctx.addIssue({ code: "custom", path: ["rowLabels"], message: "Static table row labels must match the number of printed rows." });
    }
    if (block.headerGroups && block.headerGroups.reduce((sum, group) => sum + group.span, 0) !== block.columns.length) {
      ctx.addIssue({ code: "custom", path: ["headerGroups"], message: "Grouped table header spans must match the table column count." });
    }
    block.headerGroups?.forEach((group, index) => {
      if (group.rowSpan === 2 && group.span !== 1) ctx.addIssue({ code: "custom", path: ["headerGroups", index, "rowSpan"], message: "Only a single leading table column can span two header rows." });
    });
    const closedGroups = new Set<string>();
    let activeGroup: string | undefined;
    block.columns.forEach((column, index) => {
      if (column.group !== activeGroup) {
        if (activeGroup) closedGroups.add(activeGroup);
        if (column.group && closedGroups.has(column.group)) {
          ctx.addIssue({ code: "custom", path: ["columns", index, "group"], message: "Grouped table columns must be contiguous." });
        }
        activeGroup = column.group;
      }
    });
  }),
  z.object({ type: z.literal("paragraph"), text: z.string().trim().min(1).max(2000) }).strict(),
  z.object({ type: z.literal("signatures"), fields: z.array(htmlFieldSchema).min(1).max(8) }).strict(),
]);

const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const logoBadgeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    text: safeLabel,
    shape: z.enum(["square", "rounded", "circle", "pill"]).optional(),
    bgColor: colorSchema.optional(),
    textColor: colorSchema.optional(),
    widthMm: z.number().min(6).max(50).optional(),
    heightMm: z.number().min(6).max(50).optional(),
  }).strict(),
  z.object({
    kind: z.literal("image"),
    widthMm: z.number().min(6).max(50).optional(),
    heightMm: z.number().min(6).max(50).optional(),
  }).strict(),
]);
const htmlFormSchema = z.object({
  version: z.literal(1),
  pageOrientation: z.enum(["portrait", "landscape"]).optional(),
  header: z.object({
    layout: z.enum(["panel", "plain", "none", "custom"]).optional(),
    logoBadge: logoBadgeSchema.optional(),
    sections: z.array(z.object({
      id: keySchema,
      title: optionalLabel,
      blocks: z.array(blockSchema).min(1).max(50),
      split: z.object({ id: keySchema, columns: z.union([z.literal(2), z.literal(3)]), column: z.number().int().min(0).max(2), widths: z.array(z.number().int().min(15).max(85)).min(2).max(3) }).strict().optional(),
    }).strict().superRefine((section, ctx) => {
      if (section.split && (section.split.column >= section.split.columns || section.split.widths.length !== section.split.columns || section.split.widths.reduce((sum, width) => sum + width, 0) !== 100)) {
        ctx.addIssue({ code: "custom", path: ["split"], message: "Split column index and widths must match its column count and total 100%." });
      }
    })).min(1).max(20).optional(),
  }).strict().superRefine((header, ctx) => {
    if (header.layout === "custom" && !header.sections?.length) {
      ctx.addIssue({ code: "custom", path: ["sections"], message: "Custom headers require at least one section." });
    }
    if (header.layout !== "custom" && header.sections?.length) {
      ctx.addIssue({ code: "custom", path: ["sections"], message: "Header sections are only valid with the custom layout." });
    }
  }).optional(),
  meta: z.object({
    title: requiredLabel("Untitled form"),
    subtitle: optionalLabel,
    organization: optionalLabel,
    documentNumber: optionalLabel,
    revision: optionalLabel,
    issueDate: optionalLabel,
  }).strict(),
  theme: z.object({ primary: colorSchema, border: colorSchema }).strict(),
  pages: z.array(z.object({ sections: z.array(z.object({
    id: keySchema,
    title: optionalLabel,
    blocks: z.array(blockSchema).min(1).max(50),
    split: z.object({
      id: keySchema,
      columns: z.union([z.literal(2), z.literal(3)]),
      column: z.number().int().min(0).max(2),
      widths: z.array(z.number().int().min(15).max(85)).min(2).max(3),
    }).strict().optional(),
  }).strict().superRefine((section, ctx) => {
    if (section.split && (section.split.column >= section.split.columns || section.split.widths.length !== section.split.columns || section.split.widths.reduce((sum, width) => sum + width, 0) !== 100)) {
      ctx.addIssue({ code: "custom", path: ["split"], message: "Split column index and widths must match its column count and total 100%." });
    }
  })).min(1).max(40) }).strict()).min(1).max(20),
}).strict();

export function resolveHtmlFormOrientation(document: Pick<HtmlFormDocument, "pages" | "pageOrientation">): "portrait" | "landscape" {
  // The source page geometry is the strongest layout signal when present.
  if (document.pageOrientation) return document.pageOrientation;
  const hasWideBlock = document.pages.some((page) => page.sections.some((section) => section.blocks.some((block) =>
    (block.type === "table" && block.columns.length >= 8)
    || (block.type === "fields" && block.columns >= 6)
    || (block.type === "matrix" && block.options.length + 1 >= 8)
    || (block.type === "signatures" && block.fields.length >= 5)
  )));
  if (hasWideBlock) return "landscape";
  return "portrait";
}

export function validateHtmlFormDocument(value: unknown): HtmlFormDocument {
  const raw = htmlFormSchema.parse(value);
  const parsed = { ...raw, pageOrientation: resolveHtmlFormOrientation(raw) };
  const keys = new Set<string>();
  const addKey = (key: string) => {
    if (keys.has(key)) throw new Error(`Duplicate HTML form field key: ${key}`);
    keys.add(key);
  };
  for (const page of parsed.pages) {
    const seenSplitIds = new Set<string>();
    for (let index = 0; index < page.sections.length;) {
      const split = page.sections[index]!.split;
      if (!split) { index += 1; continue; }
      const group: typeof page.sections = [];
      while (index < page.sections.length && page.sections[index]!.split?.id === split.id) {
        const current = page.sections[index]!.split!;
        if (current.columns !== split.columns || current.widths.join(",") !== split.widths.join(",")) {
          throw new Error(`Split layout ${split.id} must use consistent columns and widths.`);
        }
        group.push(page.sections[index]!);
        index += 1;
      }
      if (seenSplitIds.has(split.id)) throw new Error(`Split layout ${split.id} must be one adjacent group.`);
      seenSplitIds.add(split.id);
      const usedColumns = new Set(group.map((section) => section.split!.column));
      if (usedColumns.size !== split.columns) throw new Error(`Split layout ${split.id} must provide a section for every column.`);
    }
  }
  for (const page of parsed.pages) for (const section of page.sections) for (const block of section.blocks) {
    if (block.type === "fields") {
      for (const row of block.rows) for (const item of row) {
        if ("type" in item && item.type === "static") {
          if (item.key) addKey(item.key);
        } else addKey(item.key);
      }
    } else if (block.type === "matrix") {
      for (const item of block.items) addKey(item.key);
    } else if (block.type === "choices" || block.type === "textarea") addKey(block.field.key);
    else if (block.type === "table") {
      addKey(block.key);
      for (const column of block.columns) addKey(`${block.key}_${column.key}`);
    } else if (block.type === "signatures") for (const field of block.fields) addKey(field.key);
  }
  return parsed as HtmlFormDocument;
}

export function collectHtmlFormFields(document: HtmlFormDocument): HtmlFormField[] {
  const fields: HtmlFormField[] = [];
  for (const page of document.pages) for (const section of page.sections) for (const block of section.blocks) {
    if (block.type === "fields") fields.push(...block.rows.flat().filter((item): item is HtmlFormField => !("type" in item && item.type === "static")));
    else if (block.type === "matrix") fields.push(...block.items.map((item) => ({ key: item.key, label: item.label, type: "choice" as const, options: block.options, multiple: block.multiple })));
    else if (block.type === "choices" || block.type === "textarea") fields.push(block.field);
    else if (block.type === "signatures") fields.push(...block.fields);
  }
  return fields;
}
