"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, FileUp, Loader2, Sparkles } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { HtmlFormView, type HtmlTableValues } from "@/components/forms/HtmlFormView";
import { apiUrl } from "@/lib/client/apiBase";
import { buildWorkspaceReturnHref } from "@/lib/client/workspaceNavigation";
import { requestWorkspaceRevalidate } from "@/lib/client/requestWorkspaceRevalidate";
import { patchWorkspaceTemplateCaches } from "@/lib/client/workspaceCache";
import { writeAuditTemplateCache, writeAuditTemplateCacheDurable, type AuditTemplatePayload } from "@/lib/client/auditTemplateCache";
import type { FormSchemaV1 } from "@/types/forms";
import { MY_FORMS_CATEGORY_FILTER } from "@/lib/workspacePayload";
import { collectHtmlFormFields } from "@/lib/documents/htmlFormSchema";
import { resolveSourceMimeType } from "@/lib/ai/sourceDocument";
import type { DocumentTemplateV1 } from "@/types/documentForms";
import { useResolvedTenantSlug } from "@/lib/client/resolveTenantSlug";

const PREVIEW_ROWS = 20;

function buildPreviewTables(template: DocumentTemplateV1 | null): HtmlTableValues {
  if (!template?.htmlForm) return {};
  const tables: HtmlTableValues = {};
  for (const page of template.htmlForm.pages) for (const section of page.sections) for (const block of section.blocks) {
    if (block.type !== "table") continue;
    const count = block.dynamicRows ? Math.max(block.initialRows, PREVIEW_ROWS) : block.initialRows;
    tables[block.key] = Array.from({ length: count }, () => Object.fromEntries(block.columns.map((column) => [column.key, ""])));
  }
  return tables;
}

function workspaceHref(tenantSlug: string, categoryId: string | null) {
  return buildWorkspaceReturnHref(tenantSlug, { categoryId: categoryId || MY_FORMS_CATEGORY_FILTER, refresh: true });
}

async function cacheSavedTemplate(
  tenantSlug: string,
  userId: string | null,
  result: Record<string, unknown>
) {
  const templateId = typeof result.templateId === "string" ? result.templateId : "";
  const title = typeof result.title === "string" ? result.title : "";
  const schema = result.schema;
  const updatedAt = typeof result.updatedAt === "string" ? result.updatedAt : new Date().toISOString();
  const tenantResult = result.tenant as { slug?: unknown; name?: unknown; logoUrl?: unknown } | undefined;
  if (!templateId || !title || !schema || typeof schema !== "object") {
    throw new Error("The form was saved, but its offline copy could not be prepared. Reconnect and reopen it.");
  }

  const payload: AuditTemplatePayload = {
    tenant: {
      slug: typeof tenantResult?.slug === "string" ? tenantResult.slug : tenantSlug,
      name: typeof tenantResult?.name === "string" ? tenantResult.name : tenantSlug,
      logoUrl: typeof tenantResult?.logoUrl === "string" ? tenantResult.logoUrl : null,
    },
    template: {
      id: templateId,
      title,
      schema: schema as FormSchemaV1,
      updatedAt,
    },
  };
  // Make the new form visible in the workspace immediately, including on the
  // native app where the prepared offline snapshot can otherwise mask a fresh
  // server response. The explicit revalidation below still reconciles the cache.
  patchWorkspaceTemplateCaches(userId, tenantSlug, {
    id: templateId,
    title,
    updatedAt,
    categoryId: typeof result.categoryId === "string" ? result.categoryId : null,
  });
  // Populate the synchronous cache before navigation, then confirm the durable
  // IndexedDB copy so this newly-created form is also ready for offline use.
  writeAuditTemplateCache(tenantSlug, templateId, payload);
  await writeAuditTemplateCacheDurable(tenantSlug, templateId, payload);
}

export function DocumentImportClient({ tenantSlug }: { tenantSlug: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTenantSlug = useResolvedTenantSlug(tenantSlug);
  const { session } = useAuth();
  const token = session?.access_token || "";
  const [file, setFile] = useState<File | null>(null);
  const [template, setTemplate] = useState<DocumentTemplateV1 | null>(null);
  const [reviewNotes, setReviewNotes] = useState<string[]>([]);
  const requestedCategoryId = searchParams.get("categoryId") || "";
  const initialCategoryId = requestedCategoryId === "my-forms" ? "" : requestedCategoryId;
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildProgress, setBuildProgress] = useState(5);
  const [buildProgressStep, setBuildProgressStep] = useState(0);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<"upload" | "review">("upload");
  const previewTables = useMemo(() => buildPreviewTables(template), [template]);
  const buildProgressSteps = ["Reading your document", "Arranging sections and fields", "Checking labels and layout"];

  useEffect(() => {
    if (!building) return;
    const timer = window.setInterval(() => {
      setBuildProgress((value) => Math.min(92, value + Math.max(1, (92 - value) * 0.075)));
      setBuildProgressStep((value) => Math.min(buildProgressSteps.length - 1, value + 1));
    }, 850);
    return () => window.clearInterval(timer);
  }, [building, buildProgressSteps.length]);

  useEffect(() => {
    setCategoryId(initialCategoryId);
  }, [initialCategoryId]);

  useEffect(() => {
    if (!token || !activeTenantSlug) return;
    fetch(`${apiUrl("/api/workspace")}?tenantSlug=${encodeURIComponent(activeTenantSlug)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((response) => response.json())
      .then((data) => setCategories(Array.isArray(data.categories) ? data.categories : []))
      .catch(() => setCategories([]));
  }, [activeTenantSlug, token]);

  function selectFile(selected: File | null) {
    setError("");
    setTemplate(null);
    setReviewNotes([]);
    setStage("upload");
    setFile(selected);
    if (!selected) return;
    if (!resolveSourceMimeType(selected)) {
      setError("Choose a PDF, JPG, or PNG file.");
      setFile(null);
    } else if (selected.size > 10 * 1024 * 1024) {
      setError("Choose a file smaller than 10 MB.");
      setFile(null);
    }
  }

  async function buildForm() {
    if (!file || !token) {
      setError(!token ? "Sign in before adding a form." : "Choose a document first.");
      return;
    }
    const buildStartedAt = Date.now();
    setBusy(true);
    setBuilding(true);
    setBuildProgress(5);
    setBuildProgressStep(0);
    setError("");
    try {
      const body = new FormData();
      body.set("tenantSlug", activeTenantSlug);
      body.set("file", file);
      const response = await fetch(apiUrl("/api/templates/document-rebuild-analyze"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Could not build the form (${response.status}).`);
      if (result.reused) {
        await cacheSavedTemplate(activeTenantSlug, session?.user?.id || null, result);
        requestWorkspaceRevalidate(activeTenantSlug);
        router.push(workspaceHref(activeTenantSlug, typeof result.categoryId === "string" ? result.categoryId : null));
        return;
      }
      setTemplate(result.template as DocumentTemplateV1);
      setReviewNotes(Array.isArray(result.reviewNotes) ? result.reviewNotes : []);
      setStage("review");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not build the form.");
    } finally {
      // Keep the progress feedback visible even when the API responds from a
      // warm cache or the rebuild finishes quickly.
      const minimumVisibleMs = 1200;
      const remainingVisibleMs = minimumVisibleMs - (Date.now() - buildStartedAt);
      if (remainingVisibleMs > 0) await new Promise((resolve) => window.setTimeout(resolve, remainingVisibleMs));
      setBusy(false);
      setBuilding(false);
      setBuildProgress(0);
    }
  }

  async function saveForm() {
    if (!file || !template?.htmlForm || !token || !activeTenantSlug) return;
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.set("tenantSlug", activeTenantSlug);
      body.set("title", template.title);
      body.set("categoryId", categoryId);
      body.set("schema", JSON.stringify(template));
      body.set("file", file);
      const response = await fetch(apiUrl("/api/templates/document-rebuild-create"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Could not save the form (${response.status}).`);
      await cacheSavedTemplate(activeTenantSlug, session?.user?.id || null, result);
      requestWorkspaceRevalidate(activeTenantSlug);
      router.push(workspaceHref(activeTenantSlug, typeof result.categoryId === "string" ? result.categoryId : categoryId || null));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the form.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-[1500px] flex-col gap-5 px-3 pb-8 sm:px-5">
      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-foreground/10 bg-background/95 pb-3 pt-2 backdrop-blur">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[color-mix(in_srgb,var(--hse-teal)_10%,white)] text-[var(--hse-teal)]"><FileUp className="h-5 w-5" /></span>
          <div>
            <h1 className="text-xl font-semibold">Add a form</h1>
            <p className="text-sm text-foreground/60">{stage === "upload" ? "Upload a form your team already uses." : "Review it, then save it to your workspace."}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {stage === "review" && <button type="button" disabled={busy || !template?.title.trim()} onClick={() => void saveForm()} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-[var(--hse-teal)] px-3 text-sm font-semibold text-white disabled:opacity-45 sm:h-10 sm:px-4">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{busy ? "Saving…" : "Save form"}</button>}
          <button type="button" onClick={() => router.push(workspaceHref(activeTenantSlug || tenantSlug, null))} className="inline-flex h-9 items-center gap-2 rounded-lg border border-foreground/15 px-3 text-sm hover:bg-foreground/[0.04]"><ArrowLeft className="h-4 w-4" /><span className="hidden sm:inline">Workspace</span></button>
        </div>
      </header>

      {stage === "upload" ? (
        <section className="mx-auto flex w-full max-w-2xl flex-col gap-4 rounded-2xl border border-foreground/10 bg-background p-4 shadow-sm sm:p-6">
          <label className="flex min-h-56 cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-foreground/20 bg-foreground/[0.02] p-6 text-center transition hover:border-[var(--hse-teal)]/50 hover:bg-[color-mix(in_srgb,var(--hse-teal)_3%,white)]">
            <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-background shadow-sm"><FileUp className="h-6 w-6 text-[var(--hse-teal)]" /></span>
            <span className="font-medium">{file?.name || "Choose a blank form"}</span>
            <span className="text-sm text-foreground/55">PDF, JPG, or PNG up to 10 MB</span>
            <input className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={(event) => selectFile(event.target.files?.[0] || null)} />
          </label>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-foreground/55">You can review the form before saving it.</p>
            <button type="button" disabled={!file || busy} onClick={() => void buildForm()} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-foreground px-5 text-sm font-semibold text-background disabled:opacity-45">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{busy ? "Building form…" : "Build form"}
            </button>
          </div>
          {building && <div role="status" aria-live="polite" className="overflow-hidden rounded-xl border border-foreground/10 bg-foreground/[0.025] p-4">
            <div className="flex items-center justify-between gap-3 text-sm"><span className="font-medium">{buildProgressSteps[buildProgressStep]}…</span><span className="text-xs tabular-nums text-foreground/50">{Math.round(buildProgress)}%</span></div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-foreground/10"><div className="h-full rounded-full bg-[var(--hse-teal)] transition-[width] duration-700 ease-out" style={{ width: `${buildProgress}%` }}><div className="h-full w-1/3 animate-pulse rounded-full bg-white/50" /></div></div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] text-foreground/50">{buildProgressSteps.map((step, index) => <span key={step} className={index <= buildProgressStep ? "text-[var(--hse-teal)]" : ""}>{step}</span>)}</div>
          </div>}
        </section>
      ) : template?.htmlForm ? (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
          <section className="min-w-0 overflow-hidden rounded-xl bg-foreground/[0.035] p-2 sm:p-4">
            <HtmlFormView documentLayout={template.htmlForm} tableValues={previewTables} className="items-start" />
          </section>

          <aside className="flex min-h-0 flex-col rounded-xl border border-foreground/10 bg-background shadow-sm xl:sticky xl:top-16 xl:max-h-[calc(100dvh-5rem)]">
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              <div>
                <h2 className="font-semibold">Review form</h2>
                <p className="mt-1 text-xs text-foreground/55">Check the preview and choose where to save it.</p>
              </div>
              <label className="block text-sm font-medium">Form name
                <input value={template.title} onChange={(event) => setTemplate((current) => current ? { ...current, title: event.target.value, htmlForm: current.htmlForm ? { ...current.htmlForm, meta: { ...current.htmlForm.meta, title: event.target.value } } : undefined } : current)} className="mt-1 h-10 w-full rounded-lg border border-foreground/15 bg-background px-3 font-normal" />
              </label>
              {reviewNotes.length > 0 && <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"><p className="font-medium">A quick check</p><ul className="mt-1 list-disc space-y-1 pl-5">{reviewNotes.map((note, index) => <li key={index}>{note}</li>)}</ul></div>}
              <div className="rounded-lg bg-foreground/[0.035] px-3 py-2 text-xs text-foreground/60">{collectHtmlFormFields(template.htmlForm).length} fillable fields · {template.htmlForm.pages.length} page{template.htmlForm.pages.length === 1 ? "" : "s"}</div>
              <label className="block text-sm font-medium">Save in folder
                <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-foreground/15 bg-background px-3 font-normal">
                  <option value="">My forms</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                </select>
              </label>
            </div>
            <div className="sticky bottom-0 flex shrink-0 items-center rounded-b-xl border-t border-foreground/10 bg-background p-3">
              <button type="button" disabled={busy} onClick={() => { setStage("upload"); setTemplate(null); setError(""); }} className="h-10 w-full rounded-xl px-3 text-sm text-foreground/60 hover:bg-foreground/[0.04]">Choose another document</button>
            </div>
          </aside>
        </div>
      ) : null}

      {error && <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
    </main>
  );
}
