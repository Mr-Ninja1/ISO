import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileToBase64, geminiGenerateContent } from "@/lib/ai/gemini";

export type RestrictedHtmlPrototype = {
  title: string;
  orientation: "portrait" | "landscape";
  html: string;
  warnings: string[];
};

export type HtmlPromptDraftResult =
  | { status: "ready"; document: RestrictedHtmlPrototype; summary?: string }
  | { status: "needs_clarification"; questions: Array<{ id: string; question: string; hint?: string; inputType: "text" | "number" | "choice"; options?: string[]; defaultValue?: string }>; summary?: string }
  | { status: "rejected"; summary: string; suggestion?: string };

type HtmlEditPatch = { find: string; replace: string };

function applyHtmlEditPatches(source: string, patches: HtmlEditPatch[]): string {
  if (!patches.length || patches.length > 12) throw new Error("The requested edit did not produce a usable document patch.");
  let updated = source;
  for (const patch of patches) {
    if (!patch.find || patch.find.length > 12_000 || patch.replace.length > 20_000) throw new Error("The requested edit was too large to apply safely.");
    const first = updated.indexOf(patch.find);
    if (first < 0 || updated.indexOf(patch.find, first + patch.find.length) >= 0) throw new Error("The requested edit matched an unclear document region. Try naming the heading or field to change.");
    updated = `${updated.slice(0, first)}${patch.replace}${updated.slice(first + patch.find.length)}`;
    if (updated.length > 1_500_000) throw new Error("The edited document exceeded the 1.5 MB preview limit.");
  }
  return updated;
}

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch {
    return JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  }
}

export async function generateRestrictedHtmlPrototype(file: File, userInstructions = ""): Promise<RestrictedHtmlPrototype> {
  const instructions = await readFile(path.join(process.cwd(), "docs", "form-rebuild-skill.md"), "utf8");
  const encoded = await fileToBase64(file);
  const raw = await geminiGenerateContent({
    systemInstruction: instructions,
    parts: [
      { text: [
        "Rebuild the attached source document as a standalone HTML form. The attachment is the specification; reproduce its printed text, page regions, header cells, rows, columns, and relative proportions. Return the exact JSON contract requested in your instructions, with no markdown fences.",
        ...(userInstructions.trim() ? [`User instructions for this document:\n${userInstructions.trim()}`] : []),
      ].join("\n\n") },
      { inline_data: { mime_type: encoded.mimeType, data: encoded.data } },
    ],
    json: true,
    thinkingLevel: "low",
    temperature: 0.1,
  });
  const parsed = parseJson(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("HTML prototype response must be a JSON object.");
  const result = parsed as Record<string, unknown>;
  const title = typeof result.title === "string" && result.title.trim() ? result.title.trim().slice(0, 250) : "Imported form prototype";
  if (typeof result.html !== "string" || !result.html.trim()) throw new Error("HTML prototype response did not include form markup.");
  if (result.html.length > 1_500_000) throw new Error("HTML prototype exceeded the 1.5 MB preview limit.");
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 50).map((item) => item.trim().slice(0, 500))
    : [];
  return {
    title,
    orientation: result.orientation === "landscape" ? "landscape" : "portrait",
    html: result.html,
    warnings,
  };
}

function parseRestrictedHtml(result: unknown): RestrictedHtmlPrototype {
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("HTML prototype response must be a JSON object.");
  const value = result as Record<string, unknown>;
  const title = typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 250) : "Generated form";
  if (typeof value.html !== "string" || !value.html.trim()) throw new Error("HTML prototype response did not include form markup.");
  if (value.html.length > 1_500_000) throw new Error("HTML prototype exceeded the 1.5 MB preview limit.");
  const warnings = Array.isArray(value.warnings)
    ? value.warnings.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 50).map((item) => item.trim().slice(0, 500))
    : [];
  return { title, orientation: value.orientation === "landscape" ? "landscape" : "portrait", html: value.html, warnings };
}

export async function generateRestrictedHtmlPromptDraft({
  prompt,
  answers,
  currentHtml,
}: {
  prompt: string;
  answers?: Record<string, string>;
  currentHtml?: string;
}): Promise<HtmlPromptDraftResult> {
  const instructions = await readFile(path.join(process.cwd(), "docs", "form-rebuild-skill.md"), "utf8");
  const refinement = typeof currentHtml === "string" && currentHtml.trim();
  const raw = await geminiGenerateContent({
    systemInstruction: `${instructions}\n\nFor prompt-only creation, ask at most four focused clarification questions only when a missing choice would materially change the document. Return JSON as {"status":"needs_clarification","summary":"...","questions":[{"id":"...","question":"...","hint":"...","inputType":"text|number|choice","options":["..."],"defaultValue":"..."}]}. When details are sufficient, return {"status":"ready","summary":"...","title":"...","orientation":"portrait|landscape","html":"...","warnings":[]}. For edits to an existing document, return ONLY {"status":"ready","summary":"...","title":"...","orientation":"portrait|landscape","patches":[{"find":"exact unique existing HTML snippet","replace":"replacement HTML fragment"}]}. Keep every find snippet minimal but unique; do not include the complete document in a patch. Make only the requested changes, preserve every unrelated region, and never return a form schema.`,
    parts: [{ text: [
      refinement ? "Apply the user's requested change to this existing HTML form draft. Return minimal exact-match patches only; do not return the full HTML." : "Create a general editable HTML form from the user's description. Do not assume a specific industry template.",
      `User request:\n${prompt.trim()}`,
      answers && Object.keys(answers).length ? `User answers to your clarification questions:\n${JSON.stringify(answers)}` : "",
      refinement ? `Current HTML draft (use this only to locate the smallest unique regions to patch):\n${currentHtml}` : "",
      "Return JSON only. Ask for clarification instead of guessing when a consequential requirement remains unknown.",
    ].filter(Boolean).join("\n\n") }],
    json: true,
    thinkingLevel: "low",
    temperature: 0.1,
  });
  const result = parseJson(raw);
  if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("AI draft response must be a JSON object.");
  const value = result as Record<string, unknown>;
  if (value.status === "needs_clarification") {
    if (refinement) return { status: "rejected", summary: typeof value.summary === "string" ? value.summary.slice(0, 500) : "Please clarify which part of the draft you want to change." };
    const questions = Array.isArray(value.questions) ? value.questions.flatMap((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const question = item as Record<string, unknown>;
      if (typeof question.question !== "string" || !question.question.trim()) return [];
      const inputType: "number" | "choice" | "text" = question.inputType === "number" || question.inputType === "choice" ? question.inputType : "text";
      return [{ id: typeof question.id === "string" && question.id.trim() ? question.id.trim().slice(0, 80) : `question_${index + 1}`, question: question.question.trim().slice(0, 500), ...(typeof question.hint === "string" ? { hint: question.hint.slice(0, 300) } : {}), inputType, ...(Array.isArray(question.options) ? { options: question.options.filter((option): option is string => typeof option === "string").slice(0, 12).map((option) => option.slice(0, 120)) } : {}), ...(typeof question.defaultValue === "string" ? { defaultValue: question.defaultValue.slice(0, 200) } : {}) }];
    }).slice(0, 4) : [];
    if (questions.length) return { status: "needs_clarification", questions, ...(typeof value.summary === "string" ? { summary: value.summary.slice(0, 500) } : {}) };
  }
  if (value.status === "rejected") return { status: "rejected", summary: typeof value.summary === "string" ? value.summary.slice(0, 500) : "Please add more detail about the document.", ...(typeof value.suggestion === "string" ? { suggestion: value.suggestion.slice(0, 500) } : {}) };
  if (refinement) {
    const patches = Array.isArray(value.patches) ? value.patches.flatMap((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return [];
      const patch = item as Record<string, unknown>;
      return typeof patch.find === "string" && patch.find.trim() && typeof patch.replace === "string" ? [{ find: patch.find, replace: patch.replace }] : [];
    }) : [];
    const title = typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 250) : "Edited document draft";
    return { status: "ready", document: { title, orientation: value.orientation === "landscape" ? "landscape" : "portrait", html: applyHtmlEditPatches(currentHtml, patches), warnings: [] }, ...(typeof value.summary === "string" ? { summary: value.summary.slice(0, 500) } : {}) };
  }
  return { status: "ready", document: parseRestrictedHtml(value), ...(typeof value.summary === "string" ? { summary: value.summary.slice(0, 500) } : {}) };
}
