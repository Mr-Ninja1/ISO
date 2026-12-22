import { z } from "zod";
import type { FieldDef, FormSchemaV1, FormSection, GridSection, SimpleFieldDef } from "@/types/forms";
import { buildGridRowDefaults, clampGridRowCount, getGridFieldMap } from "@/lib/gridLayout";
import { isStaticColumn } from "@/lib/formFieldConstants";

function emptyStringToUndefined(value: unknown) {
  if (value === "") return undefined;
  return value;
}

function numberFromString(value: unknown) {
  if (value === "" || value == null) return undefined;
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
}

function photoValueFromInput(value: unknown) {
  if (value == null || value === "") return undefined;
  if (Array.isArray(value)) {
    const next = value.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    return next.length ? next : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return trimmed;
  }
  return value;
}

function checkboxValueFromLegacyInput(value: unknown) {
  if (value == null || value === "") return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "on", "yes", "checked", "check", "✓", "✔"].includes(normalized)) return normalized === "check" || normalized === "✓" || normalized === "✔" ? "check" : true;
    if (["cross", "x", "✗", "✘"].includes(normalized)) return "cross";
    if (["false", "0", "off", "no", "unchecked"].includes(normalized)) return false;
    return value;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of ["mark", "state", "value"]) {
      if (Object.prototype.hasOwnProperty.call(record, key)) return checkboxValueFromLegacyInput(record[key]);
    }
    for (const key of ["checked", "isChecked"]) {
      if (typeof record[key] === "boolean") return record[key];
    }
  }
  return value;
}

function yesNoValueFromLegacyInput(value: unknown) {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "number" && (value === 0 || value === 1)) return value === 1 ? "yes" : "no";
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") return value;
  const normalized = value.trim().toLowerCase();
  if (["yes", "y", "true", "1"].includes(normalized)) return "yes";
  if (["no", "n", "false", "0"].includes(normalized)) return "no";
  return value;
}

function fieldToZod(field: FieldDef | SimpleFieldDef) {
  switch (field.type) {
    case "text": {
      const requiredInner = z.string().min(1, "Required");
      const optionalInner = z.string().optional();

      return field.required
        ? z.preprocess(emptyStringToUndefined, requiredInner)
        : z.preprocess(emptyStringToUndefined, optionalInner);
    }
    case "date": {
      const requiredInner = z.string().min(1, "Required");
      const optionalInner = z.string().optional();
      return field.required
        ? z.preprocess(emptyStringToUndefined, requiredInner)
        : z.preprocess(emptyStringToUndefined, optionalInner);
    }
    case "number": {
      let inner = z.number();
      if (typeof (field as any).min === "number") inner = inner.min((field as any).min);
      if (typeof (field as any).max === "number") inner = inner.max((field as any).max);
      return field.required
        ? z.preprocess(numberFromString, inner)
        : z.preprocess(numberFromString, inner.optional());
    }
    case "temp": {
      let inner = z.number();
      if (typeof field.min === "number") inner = inner.min(field.min);
      if (typeof field.max === "number") inner = inner.max(field.max);

      return field.required
        ? z.preprocess(numberFromString, inner)
        : z.preprocess(numberFromString, inner.optional());
    }
    case "signature": {
      const requiredInner = z.string().min(1, "Required");
      const optionalInner = z.string().optional();

      return field.required
        ? z.preprocess(emptyStringToUndefined, requiredInner)
        : z.preprocess(emptyStringToUndefined, optionalInner);
    }
    case "photo": {
      const single = z.string().min(1, "Required");
      const multiple = z.array(z.string().min(1, "Required")).min(1, "Attach at least one photo");
      const requiredInner = z.union([single, multiple]);
      const optionalInner = z.union([z.string(), z.array(z.string())]).optional();
      return field.required
        ? z.preprocess(photoValueFromInput, requiredInner)
        : z.preprocess(photoValueFromInput, optionalInner);
    }
    case "checkbox": {
      const inner = z.union([z.boolean(), z.enum(["check", "cross", "true", "on"])]);
      return z.preprocess(checkboxValueFromLegacyInput, field.required ? inner : inner.optional());
    }
    case "yesno": {
      const requiredInner = z.enum(["yes", "no"]);
      const optionalInner = z.enum(["yes", "no"]).optional();
      return field.required
        ? z.preprocess(yesNoValueFromLegacyInput, requiredInner)
        : z.preprocess(yesNoValueFromLegacyInput, optionalInner);
    }
    case "time": {
      const requiredInner = z.string().min(1, "Required");
      const optionalInner = z.string().optional();
      return field.required
        ? z.preprocess(emptyStringToUndefined, requiredInner)
        : z.preprocess(emptyStringToUndefined, optionalInner);
    }
    case "static": {
      // Template-seeded text; still part of submitted row data for reports.
      const requiredInner = z.string().min(1, "Required");
      const optionalInner = z.string().optional();
      return field.required
        ? z.preprocess(emptyStringToUndefined, requiredInner)
        : z.preprocess(emptyStringToUndefined, optionalInner);
    }
    case "dynamic-table": {
      const row = z.record(z.string(), z.any());
      const base = z.array(row);
      return field.required ? base.min(1, "Add at least one row") : base.optional();
    }
    case "display": {
      return z.any().optional();
    }
    default: {
      // Exhaustive check
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const _never: never = field;
      return z.any();
    }
  }
}

function getSections(schema: FormSchemaV1): FormSection[] {
  if (Array.isArray(schema.sections) && schema.sections.length) return schema.sections;
  return [{ type: "fields", fields: schema.fields ?? [] }];
}

function isActiveField(field: { isActive?: boolean }) {
  return field.isActive !== false;
}

/** Display labels are read-only; they are not part of submitted audit data. */
function isInputField(field: FieldDef | SimpleFieldDef) {
  return field.type !== "display";
}

function gridToZod(grid: GridSection) {
  const rowCount = typeof grid.rows === "number" ? clampGridRowCount(grid.rows) : 1;
  const rowShape: Record<string, z.ZodTypeAny> = {};
  const fieldMap = getGridFieldMap({ ...grid, columns: grid.columns.filter(isActiveField) }, rowCount);

  for (const field of fieldMap.values()) {
    rowShape[field.id] = fieldToZod(field);
  }

  let rowObj = z.object(rowShape);
  if (grid.mergedCells && grid.mergedCells.length > 0) {
    rowObj = rowObj.partial();
  }

  const arr = z.array(rowObj);
  if (grid.rows === "dynamic") return arr.min(1, "Add at least one row");
  if (typeof grid.rows === "number" && Number.isFinite(grid.rows) && grid.rows >= 0) {
    return arr.length(clampGridRowCount(grid.rows));
  }
  return arr;
}


export function buildZodSchema(schema: FormSchemaV1) {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const section of getSections(schema)) {
    if (section.type === "fields") {
      for (const field of section.fields.filter(isActiveField).filter(isInputField)) {
        shape[field.id] = fieldToZod(field);
      }
    }

    if (section.type === "grid") {
      const key = section.id || "form_data";
      shape[key] = gridToZod({ ...section, columns: section.columns.filter(isActiveField) });
    }
  }

  return z.object(shape);
}

export function buildDefaultValues(schema: FormSchemaV1) {
  const defaults: Record<string, unknown> = {};

  for (const section of getSections(schema)) {
    if (section.type === "fields") {
      for (const field of section.fields.filter(isActiveField).filter(isInputField)) {
        if (field.type === "dynamic-table") defaults[field.id] = [];
        else if (field.type === "checkbox") defaults[field.id] = false;
        else if (field.type === "photo") defaults[field.id] = [];
        else defaults[field.id] = "";
      }
    }

    if (section.type === "grid") {
      const key = section.id || "form_data";
      const activeColumns = section.columns.filter(isActiveField);
      const seedCount = Array.isArray(section.seedRows) ? section.seedRows.length : 0;
      const count =
        section.rows === "dynamic"
          ? Math.max(1, seedCount)
          : Math.max(seedCount, Math.max(0, section.rows));
      defaults[key] = Array.from({ length: count }, (_, rowIndex) =>
        buildGridRowDefaults({ ...section, columns: activeColumns }, rowIndex, count)
      );
    }
  }

  return defaults;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLegacyDraftValue(field: FieldDef | SimpleFieldDef, value: unknown): unknown {
  if (field.type === "photo") {
    if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    if (typeof value === "string" && value.trim()) return [value];
    return undefined;
  }
  if (field.type === "checkbox") {
    const normalized = checkboxValueFromLegacyInput(value);
    return typeof normalized === "boolean" || normalized === "check" || normalized === "cross" ? normalized : undefined;
  }
  if (field.type === "yesno") {
    const normalized = yesNoValueFromLegacyInput(value);
    return normalized === "yes" || normalized === "no" || normalized === "" ? normalized : undefined;
  }
  if (field.type === "dynamic-table" && Array.isArray(value)) {
    return value.filter(isPlainObject).map((row) => Object.fromEntries(
      Object.entries(row).filter(([, cell]) => typeof cell === "string" || typeof cell === "number" || typeof cell === "boolean"),
    ));
  }
  if (field.type === "date" && value instanceof Date && Number.isFinite(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return undefined;
}

/** Merge saved draft payload into schema defaults without surfacing raw objects in the UI. */
export function mergeDraftValuesIntoDefaults(
  schema: FormSchemaV1,
  base: Record<string, unknown>,
  saved: Record<string, unknown>
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...base };

  for (const section of getSections(schema)) {
    if (section.type === "fields") {
      for (const field of section.fields.filter(isActiveField).filter(isInputField)) {
        const value = saved[field.id];
        if (value === undefined) continue;
        const normalized = normalizeLegacyDraftValue(field, value);
        if (normalized !== undefined) next[field.id] = normalized;
      }
      continue;
    }

    if (section.type === "grid") {
      const key = section.id || "form_data";
      const savedRows = saved[key];
      if (!Array.isArray(savedRows)) continue;

      const activeColumns = section.columns.filter(isActiveField);
      const baseRows = Array.isArray(base[key]) ? (base[key] as Array<Record<string, unknown>>) : [];
      const rowCount = Math.max(savedRows.length, baseRows.length, 1);

      next[key] = Array.from({ length: rowCount }, (_, rowIndex) => {
        const baseRow =
          baseRows[rowIndex] ||
          buildGridRowDefaults({ ...section, columns: activeColumns }, rowIndex, rowCount);
        const savedRow = savedRows[rowIndex];
        if (!isPlainObject(savedRow)) return baseRow;

        const mergedRow: Record<string, unknown> = { ...baseRow };
        for (const [colId, cell] of Object.entries(savedRow)) {
          const column = activeColumns.find((col) => col.id === colId);
          if (!column) {
            if (typeof cell === "string" || typeof cell === "number" || typeof cell === "boolean") mergedRow[colId] = cell;
            continue;
          }
          // Never let a draft wipe template-owned static text with an empty value.
          if (isStaticColumn(column) && (cell === "" || cell == null)) {
            continue;
          }
          const normalized = normalizeLegacyDraftValue(column, cell);
          if (normalized !== undefined) mergedRow[colId] = normalized;
        }
        return mergedRow;
      });
    }
  }

  return next;
}
