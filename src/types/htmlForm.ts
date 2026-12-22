export type HtmlFormFieldType = "text" | "textarea" | "date" | "time" | "number" | "temp" | "checkbox" | "choice" | "signature";

export type HtmlFormField = {
  key: string;
  label: string;
  type: HtmlFormFieldType;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  multiple?: boolean;
  span?: number;
};

export type HtmlFormTableColumn = {
  key: string;
  label: string;
  type: HtmlFormFieldType;
  width?: number;
  group?: string;
  options?: string[];
  multiple?: boolean;
};

export type HtmlFormTableHeaderGroup = {
  label: string;
  span: number;
  rowSpan?: 1 | 2;
};

export type HtmlFormBlock =
  | { type: "fields"; columns: number; rows: Array<Array<HtmlFormField | { type: "static"; key?: string; label: string; span?: number }>> }
  | { type: "matrix"; label?: string; options: string[]; multiple?: boolean; items: Array<{ key: string; label: string }> }
  | { type: "choices"; field: HtmlFormField }
  | { type: "textarea"; field: HtmlFormField; lines?: number }
  | { type: "table"; key: string; label?: string; columns: HtmlFormTableColumn[]; headerGroups?: HtmlFormTableHeaderGroup[]; rowLabels?: string[]; initialRows: number; dynamicRows: boolean }
  | { type: "paragraph"; text: string }
  | { type: "signatures"; fields: HtmlFormField[] };

export type HtmlFormSection = {
  id: string;
  title?: string;
  blocks: HtmlFormBlock[];
  split?: { id: string; columns: 2 | 3; column: number; widths: number[] };
};

export type HtmlFormLogoBadge =
  | { kind: "text"; text: string; shape?: "square" | "rounded" | "circle" | "pill"; bgColor?: string; textColor?: string; widthMm?: number; heightMm?: number }
  | { kind: "image"; widthMm?: number; heightMm?: number };

export type HtmlFormDocument = {
  version: 1;
  pageOrientation?: "portrait" | "landscape";
  header?: { layout?: "panel" | "plain" | "none" | "custom"; logoBadge?: HtmlFormLogoBadge; sections?: HtmlFormSection[] };
  meta: {
    title: string;
    subtitle?: string;
    organization?: string;
    documentNumber?: string;
    revision?: string;
    issueDate?: string;
  };
  theme: {
    primary: string;
    border: string;
  };
  pages: Array<{ sections: HtmlFormSection[] }>;
};
