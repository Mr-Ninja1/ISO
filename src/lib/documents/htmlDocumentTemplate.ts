import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import type { HtmlDocumentField, HtmlDocumentTemplateV1 } from "@/types/htmlDocument";

type HtmlNode = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: Array<{ name: string; value: string }>;
  childNodes?: HtmlNode[];
  parentNode?: HtmlNode;
};

const allowedTags = new Set([
  "html", "head", "body", "style", "div", "span", "p", "h1", "h2", "h3", "table", "colgroup", "col", "thead", "tbody", "tr", "th", "td", "strong", "em", "br", "ul", "ol", "li", "label", "input", "textarea", "select", "option",
]);
const removedTags = new Set(["script", "iframe", "frame", "object", "embed", "svg", "math", "link", "base", "form", "button", "video", "audio"]);
const allowedAttributes = new Set([
  "class", "style", "type", "accept", "colspan", "rowspan", "width", "height", "data-field", "data-type", "data-label", "data-repeat", "data-image", "data-page", "aria-label", "placeholder", "maxlength", "min", "max", "step", "rows", "cols", "multiple", "disabled", "required",
]);
const fieldTypes = new Set<HtmlDocumentField["type"]>(["text", "textarea", "number", "date", "time", "checkbox", "signature", "choice", "photo"]);

function sanitizeCss(css: string) {
  return css
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/url\s*\([^)]*\)/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/(?:behavior|-moz-binding)\s*:[^;}]*(?:;|$)/gi, "")
    .replace(/position\s*:\s*fixed\s*;?/gi, "position:static;");
}

function fallbackLabel(id: string) {
  return id.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()).slice(0, 300) || "Field";
}

function inferFieldType(declared: string | undefined, nativeType: string | undefined, tagName: string, id: string, label: string): HtmlDocumentField["type"] {
  const normalized = declared?.trim().toLowerCase();
  if (normalized && normalized !== "text" && fieldTypes.has(normalized as HtmlDocumentField["type"])) return normalized as HtmlDocumentField["type"];
  const signal = `${id} ${label}`.replace(/[_-]+/g, " ").toLowerCase();
  if (/\b(photo|photograph|picture|image|evidence attachment|attach evidence|upload evidence)\b/.test(signal)) return "photo";
  if (/\b(signature|signed by|sign off|sign-off|prepared by|checked by|verified by|reviewed by|approved by|authorized by|authorised by|inspected by)\b/.test(signal)) return "signature";
  if (tagName === "textarea" || /\b(description|comments?|observations?|remarks?|details|explanation|corrective action)\b/.test(signal)) return "textarea";
  if (/\b(date|effective|issued on|expiry)\b/.test(signal)) return "date";
  if (/\b(time|duration)\b/.test(signal)) return "time";
  if (/\b(number of|quantity|count|workers|employees|temperature|reading|amount|hours|score|age)\b/.test(signal)) return "number";
  if (tagName === "select") return "choice";
  if (nativeType === "checkbox" || /\b(yes|no|n\/a|pass|fail|compliant|approved|accepted)\b/.test(signal)) return "checkbox";
  if (["number", "date", "time"].includes(nativeType || "")) return nativeType as "number" | "date" | "time";
  return "text";
}

function walk(node: HtmlNode, visit: (node: HtmlNode) => void) {
  if (node.tagName) visit(node);
  for (const child of node.childNodes || []) walk(child, visit);
}

function cleanChildren(node: HtmlNode) {
  if (!node.childNodes) return;
  const children: HtmlNode[] = [];
  for (const child of node.childNodes) {
    const tag = child.tagName?.toLowerCase();
    if (tag && removedTags.has(tag)) continue;
    if (tag && !allowedTags.has(tag)) {
      cleanChildren(child);
      children.push(...(child.childNodes || []));
      continue;
    }
    if (child.attrs) {
      child.attrs = child.attrs.filter(({ name }) => allowedAttributes.has(name.toLowerCase()));
      for (const attribute of child.attrs) {
        const name = attribute.name.toLowerCase();
        if (name === "style") attribute.value = sanitizeCss(attribute.value);
        if (name === "class" && !/^[a-z0-9 _-]*$/i.test(attribute.value)) attribute.value = "";
        if (name === "type" && tag === "input" && !["text", "number", "date", "time", "checkbox", "file"].includes(attribute.value.toLowerCase())) attribute.value = "text";
      }
      if (tag === "input") child.attrs = child.attrs.filter(({ name }) => !["value", "checked"].includes(name.toLowerCase()));
      if (tag === "option") child.attrs = child.attrs.filter(({ name }) => name.toLowerCase() !== "selected");
      if (tag === "textarea") child.childNodes = [];
    }
    cleanChildren(child);
    children.push(child);
  }
  node.childNodes = children;
  for (const child of children) child.parentNode = node;
}

function extractFields(documentNode: HtmlNode): HtmlDocumentField[] {
  const fields: HtmlDocumentField[] = [];
  const ids = new Set<string>();
  walk(documentNode, (node) => {
    const attrs = node.attrs || [];
    const get = (key: string) => attrs.find((attribute) => attribute.name.toLowerCase() === key)?.value;
    const id = get("data-field")?.trim();
    if (!id) return;
    if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(id)) throw new Error(`Field ID "${id.slice(0, 80)}" is invalid.`);
    if (ids.has(id)) throw new Error(`Field ID "${id}" is used more than once.`);
    if (!["input", "textarea", "select"].includes(node.tagName || "")) throw new Error(`Field "${id}" must be an input, textarea, or select.`);
    const nativeType = get("type")?.toLowerCase();
    const declared = get("data-type")?.toLowerCase();
    const label = (get("data-label") || get("aria-label") || fallbackLabel(id)).trim().slice(0, 300) || fallbackLabel(id);
    const type = inferFieldType(declared, nativeType, node.tagName || "input", id, label);
    if (node.tagName === "input") {
      if (type === "textarea") {
        node.tagName = "textarea";
        node.nodeName = "textarea";
        node.attrs = attrs.filter((attribute) => !["type", "accept"].includes(attribute.name.toLowerCase()));
        node.childNodes = [];
      }
      const desiredNativeType = type === "photo" ? "file" : type === "checkbox" ? "checkbox" : type === "date" || type === "time" || type === "number" ? type : "text";
      if (type !== "textarea") {
        const typeAttribute = attrs.find((attribute) => attribute.name.toLowerCase() === "type");
        if (typeAttribute) typeAttribute.value = desiredNativeType;
        else attrs.push({ name: "type", value: desiredNativeType });
        if (type === "photo" && !get("accept")) attrs.push({ name: "accept", value: "image/*" });
      }
    }
    ids.add(id);
    fields.push({ id, type: type as HtmlDocumentField["type"], label, required: attrs.some((attribute) => attribute.name.toLowerCase() === "required") });
  });
  if (fields.length > 1000) throw new Error("A document can contain at most 1,000 fillable fields.");
  return fields;
}

export function sanitizeHtmlDocument(source: string, title: string, orientation: "portrait" | "landscape"): HtmlDocumentTemplateV1 {
  if (!source.trim()) throw new Error("The generated document is empty.");
  if (source.length > 1_500_000) throw new Error("The document exceeded the 1.5 MB limit.");
  const documentNode = parse(source) as unknown as HtmlNode;
  cleanChildren(documentNode);
  walk(documentNode, (node) => {
    if (node.tagName !== "style") return;
    for (const child of node.childNodes || []) if (typeof child.value === "string") child.value = sanitizeCss(child.value);
  });
  const fields = extractFields(documentNode);
  const html = serialize(documentNode as unknown as DefaultTreeAdapterMap["document"]);
  if (html.length > 1_500_000) throw new Error("The sanitized document exceeded the 1.5 MB limit.");
  return { format: "html-document-v1", version: 1, title: title.trim().slice(0, 250), orientation, html, fields };
}
