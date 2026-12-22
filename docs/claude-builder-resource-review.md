# Review of the Claude Form Builder Resources

**Reviewed:** 22 December 2026  
**Archive:** `../files.zip`  
**Related architecture note:** [form-builder-current-flow-and-fidelity.md](form-builder-current-flow-and-fidelity.md)

## Recommendation

The source-faithful HTML path now creates and reviews draft documents. Use the remaining stages to measure fidelity and define secure field, storage, and export contracts before saving is enabled.

The materials address the actual fidelity issue: the current layout schema can express common form grids, tables, and custom header sections, but it cannot describe every source arrangement precisely. The supplied HTML example has three independent header regions, exact relative column widths, dense printed text, and input locations. Free-form HTML can express those details more directly than the current block schema.

The example is a useful proof of direction, not proof that generated HTML is safe or production-ready. Security, field extraction, responsive preview, save/version compatibility, and PDF export all need a plan before that path can replace anything.

## What is in the archive

1. `coding-agent-prompts.md` — a staged diagnose, prototype, safety, export, validation, and regression plan.
2. `form-rebuild-skill.md` — source-faithful reconstruction instructions and an HTML output contract.
3. `incident-report-target.html` — one hand-authored example of an incident report recreated as HTML.

## Assessment by resource

### `coding-agent-prompts.md`

**Useful and mostly adopt.** Its order is sound: diagnose first, prototype without touching save, address security and field mapping, decide on export, then run a varied regression set. The requirement to compare old and new previews side by side is especially important. It will show whether HTML actually improves fidelity before the schema or storage contract changes.

**Adapt these points:**

- The current source already has some of the proposed header work and a custom header schema. The prototype should compare that current path with HTML; it should not assume the old path only has compact presets.
- Temporary raw model-output logging should be local-only, explicitly gated, excluded from production, and cleaned up after diagnosis. Documents may contain personal or company-sensitive text. Never log access tokens, API keys, or source-file bytes.
- A source screenshot and result screenshot in a repair request should be cropped to the failed region when possible. The repair should get the relevant schema fragment and region, not needlessly resend the whole form.
- The proposed success target of “no missing text” is reasonable for readable documents, but OCR uncertainty should be measured separately. An unreadable line should be reported, not fabricated.
- The regression set should track visual position as well as text and row/column counts. A header label can exist and still be in the wrong cell.

### `form-rebuild-skill.md`

**Strong general instructions.** “The attachment is the specification,” band-by-band reading, exact printed text, preserving blank rows, and treating document text as data rather than instructions all fit the product goal. Treating headers as ordinary layout regions is the right general rule; it avoids encoding one company’s document-control fields as special cases.

**The output contract needs reconciliation before use:**

- The allowed tag list omits `<input>`, `<textarea>`, and `<select>`, but the examples require fillable elements and the sample HTML uses `<input>`.
- The skill says each field should carry `data-type` and `data-label`; the sample often has only `data-field` and relies on native input type or `aria-label`.
- The sample uses `class`, `type`, `colspan`, `aria-label`, and style attributes. The sanitizer must deliberately allow the needed attributes and reject all others.
- `data-image="x,y,w,h"` implies a crop operation. The coordinate origin, page numbering, crop resolution, and image storage rules need to be defined. If crop support is not part of the first prototype, reject or report it instead of silently leaving an empty box.
- `warnings` needs a server schema and a clear UI location. It should carry uncertain or unreadable items without hiding them.

Keep the skill in a version-controlled file as the maintainable source of prompt instructions, but load/package it in a way that works in the deployed Next.js runtime. Do not assume a runtime filesystem read will be included in every hosting bundle.

### `incident-report-target.html`

**Useful visual fixture.** It demonstrates a 3-column document header, a separate document-control cell, colored section bars, unequal table columns, checkbox choices, and a repeatable people table. Those are useful cases for comparing layout fidelity.

It is hand-authored HTML, so it does not tell us how reliably Gemini will produce the same structure. It also uses a fixed 1079 px canvas and print zoom. That is a reasonable controlled prototype, but it can overflow or scale differently on phones, tablets, and different PDF engines. The prototype should compare the rendered physical page, not only the browser viewport.

## What the current code already has

- A unified upload composer and a document rebuild endpoint.
- Source-file validation, workspace permissions, quota checks, file hashing, and same-input template reuse.
- A model request that receives the original PDF/image and asks for printed text plus a form schema.
- A flexible `custom` header made from the existing form blocks and split sections.
- Schema validation, a targeted repair pass, and a local fallback for some missing printed lines.
- A renderer for HTML previews and a separate vector PDF export renderer.
- Gemini request status and duration logs. The Gemini function can receive token metrics, but the document rebuild calls do not currently store a staged raw/normalized/repaired output trace.

The current text check is word- and order-based. It does not compare bounding boxes or prove that a header value stayed in the same cell. The current document review also exposes the form name and folder, but not a targeted AI edit control for the imported HTML layout.

## Initial Stage 1 diagnosis on the supplied PDFs

I ran the three workspace PDFs through the current generator with temporary development-only stage traces. The trace files were written under the ignored `debug/form-rebuild/` directory and are removed after this summary. Model output was inspected locally; source bytes and credentials were not logged.

| Fixture | Initial layout | Text/repair result | What it tells us |
|---|---|---|---|
| `RGL-HSE-203_Vehicle_PreStart_Inspection_BLANK.pdf` | Valid custom header with the company, title/instruction, and document-control text in three header cells. Valid checklist table with 18 rows and six columns. | 18 fixed checklist item labels were missing: Tyres, wheel nuts and spare; Service brake; Parking brake; Steering; Headlights, indicators and brake lights; Horn; Windscreen, wipers and washers; Mirrors; Seat belts and seats; Engine oil, coolant and brake fluid levels; Leaks under the vehicle; Battery and terminals; Fire extinguisher (charged, in date); First aid kit; Reverse alarm and camera; Two-way radio / communication; Flag, beacon and reflective markings; Cab clean, no loose items. The repair proposed an unsupported `defaultRows` property on a table column and attempted to replace a whole array object; patch application rejected it. The local top-line fallback did not restore these body rows. | The model sees the header text, but checklist row content is not reliably mapped into `rowLabels`. Repair operations are not sufficiently constrained to the schema. The fallback is only for early top text, so it cannot recover missing body rows. |
| `RGL-HSE-201_Hot_Work_Permit_BLANK.pdf` | Valid custom header and valid form schema. | Ten checklist item labels were missing: Area inspected and hazards identified; Combustible materials removed or protected; Flammable liquids and gases removed or isolated; Gas test carried out where required; Openings in floors and walls covered or protected; Fire extinguisher available at the work area; Fire watch assigned during the work and after it ends; Welding screens or fire blankets in place; Ventilation or extraction adequate; Workers briefed on the hazards and emergency procedure. The repair only set `initialRows` to 10 and did not put the printed items into `rowLabels`; the output remained incomplete and carried a review note. | Schema validity and row-count validity do not prove content coverage. The repair prompt should explicitly map printed first-column text to `rowLabels`. |
| `RGL-HSE-205_Incident_NearMiss_Report_BLANK.pdf` | Valid custom header, two tables with printed row labels, and the remaining printed content. | The source-to-form text check found no missing printed lines. A small footer patch was applied and validated. | The current schema can represent this simpler structure, though its relative header widths still need visual comparison. |

The generated custom headers use three equal field-grid columns in the schemas inspected. The incident report reference HTML has explicit widths of 17.2%, 59.3%, and 23.5%. The current grid schema cannot express those proportions inside a field row, so exact header geometry is not representable even when all header text is present.

The measured first model calls used `gemini-2.5-flash`, took roughly 10–17 seconds when successful, and returned about 2.3–2.5k output tokens for these documents. Repair calls took roughly 2–8 seconds. Gemini also returned intermittent 503 high-demand responses; retries sometimes succeeded and sometimes did not. Provider availability is separate from layout-schema capability and should be reported separately.

These results support the staged HTML prototype. They also show that the prototype must be evaluated on complete table content, unequal header proportions, and placement—not only successful schema validation or text count.

This is a text/schema diagnosis, not a completed visual benchmark. Aligned source, browser-preview, and exported-PDF screenshots plus geometric scores are still needed.

## Proposed staged adoption

### Stage 1 — diagnose current behavior without changing generated forms (text/schema pass completed)

The three available blank PDFs (`RGL-HSE-201`, `203`, and `205`) were run through the current generator and recorded:

- model name, status, duration, prompt/output token counts when available;
- hash or fixture ID, not the raw source PDF in general logs;
- whether JSON parsing, normalization, first validation, targeted patch, local fallback, or final validation changed the form;
- a local-only raw response and each intermediate schema for those fixtures;
- source-to-output printed text, grouped by page and approximate top/middle/bottom region;
- preview screenshots from the browser and exported PDF.

The trace used a development-only switch and private ignored directory. It was not enabled in deployed environments, and the raw debug output was removed after review. This separated provider outage, unsupported/invalid schema output, and layout/text mismatch.

### Stage 2 — generate and review HTML drafts

**Status: implemented through document creation and review.** PDF and image imports generate HTML directly. Prompt-only requests use the same HTML output path and can ask focused clarification questions first. The review screen sanitizes the generated markup into a sandboxed iframe and lets users request changes to the current draft. Refinement sends the current HTML and the new instruction without re-uploading the source PDF or image. Saving templates and submitting completed forms remain out of this stage.

Initial model runs on the three workspace fixtures returned 91 marked fields for RGL-HSE-203, 71 for RGL-HSE-201, and 48 for RGL-HSE-205. Those counts do not measure exact text or visual fidelity. The hot-work run took about 22.9 seconds after provider retries; retries can still add latency. Compare each preview directly with its source before judging fidelity.

The next measurement is visual review of the generated draft against the source: printed text and order, header blocks and proportions, table geometry, page overflow, and generation time. The HTML preview sanitizer is client-side only. Server-side HTML/CSS validation, durable field mapping, PDF export, and storage belong to later stages.
### Stage 3 — define a safe field contract

Before saving generated HTML, use a real HTML parser and server-side allowlist sanitizer. Validate unique field IDs and supported field types. Read field definitions from explicit `data-field`, `data-type`, and `data-label` attributes rather than guessing from arbitrary markup. Define a separate repeat-table contract and validate row structure.

No scripts, event handlers, external URLs, CSS imports, `url()`, fixed overlays, or unapproved style properties. Scope styles to a generated form root. Parse CSS declarations and whitelist properties; a tag allowlist alone does not make arbitrary CSS safe. Add malicious-input tests before enabling the path for users.

The source image is untrusted content too. Any image crop should be created server-side from validated page coordinates with limits on page number, crop area, resolution, and total bytes.

### Stage 4 — define storage and PDF behavior before saving HTML templates

Store generated HTML as a new versioned renderer format so existing `document-v1` and `FormSchemaV1` templates keep their current behavior. Decide whether completed forms export through browser rendering or a deterministic server renderer. Validate offline/native behavior, font availability, page sizing, and hosting time/memory limits first.

Persist a stable field manifest beside HTML: `id`, `type`, `label`, `required`, page/region, and repeat-table membership. This manifest should drive value collection and submission; the markup should not become the only source of field truth.

### Stage 5 — add selective verification and repair

For digital PDFs, extract text and geometry with PDF.js before or alongside the rebuild. For scanned images, use a short OCR/transcription pass in parallel with the layout call. Compare source text and geometry with the output. Only call a repair model when a region fails or schema validation fails, and send only that region plus its HTML/schema fragment.

Add a **Fix layout** action in review. It should send the current layout, the source or failed crop, and the user's note, then apply a targeted patch. Preserve unrelated sections and provide undo.

### Stage 6 — establish a repeatable regression set

Start with the supplied three PDFs, then add varied portrait/landscape documents, scans, photos, multi-row headers, dense control panels, long tables, and forms with no logo. Keep a source image, expected text inventory, expected row/column counts, and review notes for every fixture.

Report per fixture: missing text, misplaced text, row/column mismatch, header geometry score, preview/export difference, latency, and token usage. Run the set for prompt, model, schema, or renderer changes. Do not tune only to the incident report fixture.

## Overall judgment

The staged plan and source-faithful skill are worth using. The HTML renderer is the most promising route if the target is “close to the source” across unknown document styles, because HTML can express more precise layout than the current grid-and-block schema. The change should remain experimental until side-by-side fixtures prove that it improves layout and the field/security/export contracts are defined.

The immediate next step is to visually review the generated drafts against the three blank RGL PDFs and record missing or misplaced content. Add varied scans, landscape pages, irregular headers, and dense tables before treating the result as general.
