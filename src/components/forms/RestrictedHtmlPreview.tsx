"use client";

import { useMemo } from "react";

const allowedTags = new Set([
  "html", "head", "body", "style", "div", "span", "p", "h1", "h2", "h3", "table", "colgroup", "col", "thead", "tbody", "tr", "th", "td", "strong", "em", "br", "ul", "ol", "li", "label", "input", "textarea", "select", "option",
]);
const dangerousTags = new Set(["script", "iframe", "frame", "object", "embed", "svg", "math", "link", "base", "form", "button", "video", "audio"]);
const allowedAttributes = new Set([
  "class", "style", "type", "accept", "colspan", "rowspan", "width", "height", "data-field", "data-type", "data-label", "data-repeat", "data-image", "data-page", "aria-label", "placeholder", "maxlength", "min", "max", "step", "rows", "cols", "multiple", "disabled", "required",
]);

function sanitizeStyle(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/@font-face\b\s*\{[^}]*\}/gi, "")
    .replace(/url\s*\([^)]*\)/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/(?:behavior|-moz-binding)\s*:[^;}]*(?:;|$)/gi, "")
    .replace(/position\s*:\s*fixed\s*;?/gi, "position:static;");
}

export function sanitizeHtmlForPreview(source: string): { html: string; fieldCount: number; warnings: string[] } {
  const parsed = new DOMParser().parseFromString(source, "text/html");
  const warnings: string[] = [];
  let fieldCount = 0;
  for (const element of Array.from(parsed.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (!allowedTags.has(tag)) {
      if (dangerousTags.has(tag)) {
        element.remove();
        warnings.push(`Removed unsupported ${tag} element from preview.`);
      } else {
        element.replaceWith(...Array.from(element.childNodes));
      }
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (!allowedAttributes.has(name)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style") element.setAttribute(attribute.name, sanitizeStyle(attribute.value));
      if (name === "class" && !/^[a-z0-9 _-]*$/i.test(attribute.value)) element.removeAttribute(attribute.name);
      if (name === "type" && tag === "input" && !["text", "number", "date", "time", "checkbox", "file"].includes(attribute.value.toLowerCase())) element.setAttribute(attribute.name, "text");
      if (name === "data-type" && !["text", "textarea", "number", "date", "time", "checkbox", "signature", "choice", "photo"].includes(attribute.value.toLowerCase())) element.removeAttribute(attribute.name);
      if (name === "data-field" && attribute.value.trim()) fieldCount += 1;
    }
    if (tag === "input") {
      element.removeAttribute("value");
      element.removeAttribute("checked");
    }
  }
  const previewFit = parsed.createElement("style");
  previewFit.textContent = `
    html, body { width: 100% !important; max-width: 100% !important; min-width: 0 !important; }
    body { box-sizing: border-box !important; margin-left: 0 !important; margin-right: 0 !important; }
    body > * { max-width: 100% !important; }
    table { width: 100% !important; max-width: 100% !important; min-width: 0 !important; table-layout: auto !important; }
    td, th { min-width: 0 !important; overflow-wrap: break-word !important; }
    input, textarea, select, img { box-sizing: border-box !important; max-width: 100% !important; min-width: 0 !important; }
    input[data-field]:not([type="checkbox"]):not([type="file"]), textarea[data-field], select[data-field] { width: 100% !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important; border: 0 !important; border-bottom: 1px solid rgba(71, 85, 105, .28) !important; border-radius: 0 !important; background: transparent !important; box-shadow: none !important; outline: none !important; }
    textarea[data-field] { display: block !important; resize: vertical !important; }
    input[data-field]:not([type="checkbox"]):not([type="file"]):focus, textarea[data-field]:focus, select[data-field]:focus { border-bottom-color: rgba(15, 23, 42, .55) !important; background: rgba(15, 23, 42, .025) !important; }
    input[data-field][type="checkbox"] { accent-color: #334155; }
    input[data-field][type="file"] { border: 0 !important; background: transparent !important; box-shadow: none !important; padding: 1px !important; font: inherit !important; color: #475569 !important; }
    input[data-field][type="file"]::file-selector-button { margin-right: 6px; border: 0; border-radius: 3px; background: rgba(71, 85, 105, .08); padding: 3px 7px; color: #334155; font: inherit; }
  `;
  parsed.head.append(previewFit);
  const csp = parsed.createElement("meta");
  csp.setAttribute("http-equiv", "Content-Security-Policy");
  csp.setAttribute("content", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; connect-src 'none'; form-action 'none'; base-uri 'none'");
  parsed.head.prepend(csp);
  return { html: `<!doctype html>${parsed.documentElement.outerHTML}`, fieldCount, warnings: [...new Set(warnings)].slice(0, 8) };
}

export function RestrictedHtmlPreview({ html, title, orientation }: { html: string; title: string; orientation: "portrait" | "landscape" }) {
  const preview = useMemo(() => sanitizeHtmlForPreview(html), [html]);
  return <div className="overflow-hidden rounded-xl border border-foreground/15 bg-white">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-foreground/10 bg-background px-3 py-2 text-xs">
      <span className="font-medium">Restricted HTML prototype: {title}</span>
      <span className="text-foreground/55">{preview.fieldCount} marked fields / preview only</span>
    </div>
    {preview.warnings.length > 0 && <p className="border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">{preview.warnings.join(" ")}</p>}
    <div className="overflow-auto bg-white">
      <iframe title={`HTML prototype preview for ${title}`} sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} style={{ width: "100%" }} data-orientation={orientation} className="block h-[820px] bg-white" />
    </div>
  </div>;
}
