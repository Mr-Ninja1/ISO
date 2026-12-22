# Form Builder: Current Flow and Fidelity Opportunities

**Purpose:** describe how the current form builder turns a user request or source document into a saved form, and identify the main improvements needed for closer visual matching.

**Current as of:** 22 December 2026

## Overview

The builder accepts two kinds of input through one composer:

1. A description of a new form, with optional follow-up answers.
2. A PDF or image of an existing form, optionally accompanied by instructions.

Those paths currently use different schema systems and different review experiences. Prompt-created forms use the older `FormSchemaV1` model. PDF/image rebuilds use `DocumentTemplateV1` with an `HtmlFormDocument` layout. The distinction matters: the document path has its own header, table, and rendering rules, and a feature added to one schema does not automatically become available in the other.

```mermaid
flowchart TD
    A[User composer] --> B{Attachment selected?}
    B -- No --> C[Prompt draft API]
    C --> D{Clear enough?}
    D -- No --> E[Ask clarification questions]
    E --> C
    D -- Yes --> F[Create FormSchemaV1 draft]
    F --> G[Review structure and optionally refine by prompt]
    G --> H[Save through templates/create]
    B -- PDF or image --> I[Document rebuild analyze API]
    I --> J[Validate file, workspace access, and quota]
    J --> K[Gemini returns printed text plus HtmlFormDocument]
    K --> L[Normalize and validate layout]
    L --> M{Text omitted or layout notes?}
    M -- Yes --> N[Targeted repair, then local text recovery]
    M -- No --> O[Preview]
    N --> O
    O --> P[Save through document-rebuild-create]
```

## 1. What happens in the composer

The UI is in `src/components/forms/DocumentImportClient.tsx`.

- The user can type a request, attach a PDF/JPG/PNG, take a photo, or combine an attachment and instructions.
- Files are limited to 10 MB in the browser and validated again on the server.
- With no file selected, **Create form** starts prompt-based generation.
- With a file selected, **Create form** starts document rebuilding. The typed prompt is sent as instructions for rebuilding that file; it does not use the prompt-only clarification loop.
- Help is shown through the help modal. After a short idle period it can also open once per browser session and workspace.
- The builder displays progress while a file is being analyzed. The progress indicator is approximate rather than tied to individual AI milestones.

The file flow is not a blank PDF with editable fields overlaid on top of the original. It rebuilds the visible document as a new HTML form. The uploaded source is stored with the template so it can be retained as reference, but the preview uses the generated layout.

## 2. Prompt-only form creation

### Request and clarification

The client calls `POST /api/templates/prompt-draft` with `mode: "create"`, the prompt, and any answers to clarification questions. The route checks authentication, form permissions, workspace plan, and AI quota.

`createFormSchemaFromPrompt` in `src/lib/ai/generateFormSchema.ts` makes one Gemini call. The AI can return:

- `needs_clarification`, with up to five short questions;
- `rejected`, if the request is too unclear or unsuitable; or
- `ready`, with a `FormSchemaV1` form schema.

The UI displays clarification questions inline. After answers arrive, it sends the prompt and answers back through the same route so the AI can create the draft.

### Prompt edits and review

The prompt-created draft is shown as a structural preview. The user can change the form name and ask AI to refine the schema. `refineFormSchemaFromInput` sends the current form outline and user instruction to Gemini, asks for small JSON operations, applies those operations to a copy of the schema, and sanitizes the result. This aims to keep prompt edits local to the requested change.

The current prompt-form review shows sections and field/table types; it is not a pixel-faithful preview of a source document. The prompt flow saves through `POST /api/templates/create`.

### Prompt-form schema

`FormSchemaV1` supports fields and sections with types such as text, date, number, temperature, checkbox, yes/no, photo, signature, static text, display text, and dynamic tables. It has section layout and styling rules that differ from the document rebuild schema.

## 3. PDF/image document rebuilding

### Upload and server checks

The client sends multipart form data to `POST /api/templates/document-rebuild-analyze` with the file, workspace slug, optional instructions, and access token.

The route checks that document import is enabled and Gemini is configured. It validates the file size/type and checks the file signature bytes. It then:

1. Hashes the file and optional instructions.
2. Checks whether this same file and instruction set already produced a saved template. If so, it returns the existing template.
3. Checks workspace access, plan, and AI quota.
4. Calls `generateHtmlFormFromDocument`.

The route sets a 60-second maximum duration. The user-facing error modal has historically replaced most build failures with a generic message; the API now reports a clearer message when Gemini remains busy after retries.

### AI input and first layout

`generateHtmlFormFromDocument` in `src/lib/documents/htmlFormAi.ts` runs the first Gemini request. It sends:

- The complete PDF/image as inline model input.
- A long instruction describing the supported schema and preservation rules.
- Any user instruction.
- The source page orientation when it can be read separately from a PDF.

Gemini is asked for both:

- `printedText`: an ordered inventory of visible printed labels, headings, and fixed text;
- `htmlForm`: the proposed editable form layout.

The source is inspected visually by the model. The current pipeline does not provide a complete set of detected text boxes, line coordinates, font measurements, and cell boundaries as structured inputs to this rebuild call.

### Normalization and validation

The generated form is normalized before use. This includes title/metadata cleanup, page orientation, color defaults, header/logo normalization, and certain table header repairs. The result is validated by Zod in `src/lib/documents/htmlFormSchema.ts`.

`HtmlFormDocument` supports:

- A `panel`, `plain`, `none`, or `custom` header.
- Custom header sections made from the same block types as the page body.
- Field grids with rows, columns, and spans.
- Tables with fixed or dynamic rows, column types, and grouped headers.
- Matrices, choices, textareas, paragraphs, and signatures.
- Two- or three-column section splits with relative widths.

This is more flexible than a single fixed header, but it is still a layout schema: it describes grids, blocks, and relative column splits, not arbitrary source coordinates or all browser/PDF typography details.

### Omission check and repair

The builder compares words from the `printedText` inventory to visible text in the generated schema. If text is missing or normalization raised notes, it sends a second Gemini call with the source attached and a compact schema outline. That call is asked for small add/replace operations rather than a full regenerated form.

The server applies those operations to the existing schema and validates the result. If the targeted patch is invalid, it logs the reason and keeps the valid first form. A local fallback can add missing early printed lines as static content. If the first schema is invalid, there is a separate repair call; if that cannot produce a valid schema, the build fails.

This helps prevent a model patch from forcing a full rebuild, but the current text check is not a geometric comparison. It checks word presence and order in the schema text. It cannot prove that a label is in the correct header cell, at the correct height, or aligned to the same border as the source.

### Preview and save

The returned template is previewed with `HtmlFormView`. The document-import review currently lets users edit the form name, choose a folder, inspect review notes, and view the generated form. It does not currently expose the same AI refinement prompt used by prompt-created forms, nor a full visual section editor for the imported layout.

Saving sends the edited title, generated schema, source file, and folder to `POST /api/templates/document-rebuild-create`. The server validates the form again, stores the source document in Supabase Storage, and inserts the template in the workspace database. The client refreshes workspace data and local/offline caches before navigating back.

Completed document forms use `generateHtmlFormVectorPdf` for PDF submission. The HTML preview and the vector PDF exporter are separate renderers, so both need to support any new layout feature for a saved form to look the same in preview and submitted PDF.

## 4. Why source documents can still look different

These are the main fidelity limits in the current implementation:

1. **The model infers geometry from pixels.** It sees the source, but the rebuild request does not first give it a reliable geometric map of text, borders, cells, and regions.
2. **Text coverage is not layout coverage.** Finding the words `DOC ID`, `REV`, or a date in the output does not prove they were placed in their original right-hand header cells.
3. **Header and body are different schema regions.** Custom header sections now exist, but the AI still has to decide what belongs in the header and encode the layout using the available block model.
4. **The supported schema cannot express every document.** It has good form primitives, but not arbitrary positioned elements, image assets, nested merged cells across all structures, custom font metrics, or exact page coordinates.
5. **Preview and export have separate renderers.** A feature can look right in HTML and still need its own implementation in the PDF renderer.
6. **AI repairs are fallible.** A small patch may propose unsupported keys or an invalid table structure. The current code catches this and preserves the initial valid form, but that means some omitted text/layout may remain as a review note or fallback text.
7. **Prompt-only and source-document forms use different schemas.** Improvements to the prompt-based editor do not automatically improve visual imports.

## 5. Recommended improvements for closer visual matching

### Priority 1: Build a geometric source representation before asking AI to rebuild

For PDFs, extract text runs and bounding boxes with PDF.js, plus vector lines/rectangles where available. For images, run OCR with word/line boxes. Normalize those coordinates to page width and height and group them into regions, rows, columns, and tables. Preserve reading order and confidence.

Then give the model a compact layout tree alongside the source image, for example:

```text
page: landscape
region 1: y=0.04..0.20, 3 columns, bordered
  left: logo and organization
  center: subtitle and title
  right: 5-row document-control table
region 2: y=0.22..0.38, 4 rows, 4 cells per row
region 3: y=0.42..0.92, checklist table, 5 columns, 12 rows
```

Use the image for appearance and the geometry tree for structure. The model should choose semantic types and grouping, not estimate every border position from scratch.

### Priority 2: Represent header regions and cell geometry explicitly

Continue using flexible custom headers, but consider a shared page-layout schema for both header and body. Useful concepts include region coordinates, row/column tracks, cell spans, alignment, border sides, fill, padding, and repeat-on-page behavior. Keep a semantic layer for field type and label, separate from the visual layer for placement.

Avoid expanding the schema with one-off rules for a particular company form. Add general primitives only when multiple unrelated source layouts need them.

### Priority 3: Validate structure and placement separately

Keep schema validation for supported data types and valid forms. Add a separate visual/coverage check that can report:

- source text not represented in the form;
- output text with no source match;
- fields placed in a different region or row;
- changed column count, merged cells, or row count;
- header region height/width changes beyond a tolerance.

Let exact text and geometry checks produce different review notes so users know whether content or layout needs attention.

### Priority 4: Render and compare before accepting the draft

Render each generated page to an image, align it with the source page, and compare regions. Use OCR/text alignment for missing words and image/line comparison for borders, row heights, spacing, and header proportions. Feed a compact diff back to a targeted repair step. Keep the full document out of the repair prompt when only one header region failed.

### Priority 5: Make document review editable

Add a targeted edit box to the document-import review stage. Send the existing schema plus the instruction and only the relevant source region to the model. Show the changed area, preserve unrelated schema IDs and fields, and allow undo. This gives users control over requests like “move revision and effective date into the right header cell” without rebuilding the whole form.

### Priority 6: Add a diverse visual regression set

Use the three available RGL PDFs as initial fixtures, then add documents with unrelated structures: portrait and landscape pages, no logo, dense control tables, multi-row headers, side-by-side sections, scans, and rotated or low-resolution images. Compare rendered output against source images using both text coverage and geometry metrics. A document-specific special case should fail this set unless it improves a broad primitive.

### Priority 7: Record failure stages without exposing sensitive documents

Record whether each failure occurred in file validation, AI availability, initial JSON parsing, schema validation, targeted patch validation, or save. Keep the source file out of general logs. Aggregate failure counts by stage and model so schema changes can be distinguished from provider outages.

## 6. Questions for design/engineering review

- Is the priority faithful blank-form recreation, editable usability, or a weighted balance? Some dense source layouts may need horizontal scrolling or landscape output to stay readable.
- Should source documents be kept as visual backgrounds with interactive fields overlaid, or should the system redraw all printed content? Overlay can preserve appearance very closely but may be less responsive and harder to edit.
- Which layout features are required for a first “high fidelity” milestone: exact header cells, table borders/row heights, fonts/colors, or all of these?
- Should low-confidence imports stop for a user question, or produce a draft with a region-level uncertainty list?
- Should the prompt-only and PDF/image paths migrate toward one shared layout schema, or remain separate with an explicit conversion layer?

## Source files to inspect

- `src/components/forms/DocumentImportClient.tsx` — composer, clarification UI, review, save, error/help modals.
- `src/app/api/templates/prompt-draft/route.ts` — prompt draft and refinement API.
- `src/lib/ai/generateFormSchema.ts` — prompt creation, clarifications, and targeted prompt edits.
- `src/app/api/templates/document-rebuild-analyze/route.ts` — document request validation, quota, reuse, and generation.
- `src/lib/documents/htmlFormAi.ts` — image/PDF prompt, normalization, validation, text check, targeted repair, fallback.
- `src/lib/documents/htmlFormSchema.ts` and `src/types/htmlForm.ts` — document layout schema and validation.
- `src/components/forms/HtmlFormView.tsx` and `src/app/globals.css` — HTML preview renderer.
- `src/app/api/templates/document-rebuild-create/route.ts` — document template validation and save.
- `src/lib/htmlFormPdfExport.ts` — completed-form vector PDF renderer.
- `src/app/api/templates/create/route.ts` and `src/lib/templateVersioning.ts` — prompt-form save and schema metadata.
