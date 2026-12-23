"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Camera, CircleHelp, FileUp, Loader2, Paperclip, Sparkles, WandSparkles, X } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { RestrictedHtmlPreview } from "@/components/forms/RestrictedHtmlPreview";
import { apiUrl } from "@/lib/client/apiBase";
import { buildWorkspaceReturnHref } from "@/lib/client/workspaceNavigation";
import { writeAuditTemplateCache, writeAuditTemplateCacheDurable, type AuditTemplatePayload } from "@/lib/client/auditTemplateCache";
import { patchWorkspaceTemplateCaches } from "@/lib/client/workspaceCache";
import type { AiClarificationQuestion } from "@/lib/ai/types";
import { MY_FORMS_CATEGORY_FILTER } from "@/lib/workspacePayload";
import { resolveSourceMimeType } from "@/lib/ai/sourceDocument";
import { useResolvedTenantSlug } from "@/lib/client/resolveTenantSlug";

type HtmlPrototype = { title: string; orientation: "portrait" | "landscape"; html: string; warnings: string[] };

function workspaceHref(tenantSlug: string) {
  return buildWorkspaceReturnHref(tenantSlug, { categoryId: MY_FORMS_CATEGORY_FILTER });
}

export function DocumentImportClient({ tenantSlug }: { tenantSlug: string }) {
  const router = useRouter();
  const activeTenantSlug = useResolvedTenantSlug(tenantSlug);
  const { session, user } = useAuth();
  const token = session?.access_token || "";
  const [file, setFile] = useState<File | null>(null);
  const [htmlPrototype, setHtmlPrototype] = useState<HtmlPrototype | null>(null);
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState(false);
  const [buildProgress, setBuildProgress] = useState(5);
  const [buildProgressStep, setBuildProgressStep] = useState(0);
  const [error, setError] = useState("");
  const [stage, setStage] = useState<"upload" | "review">("upload");
  const [prompt, setPrompt] = useState("");
  const [clarificationQuestions, setClarificationQuestions] = useState<AiClarificationQuestion[]>([]);
  const [clarificationAnswers, setClarificationAnswers] = useState<Record<string, string>>({});
  const [refinePrompt, setRefinePrompt] = useState("");
  const [promptSummary, setPromptSummary] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const helpSeenRef = useRef(false);
  const buildProgressSteps = ["Reading your input", "Creating the page layout", "Checking the draft"];

  useEffect(() => {
    if (!building) return;
    const timer = window.setInterval(() => {
      setBuildProgress((value) => Math.min(92, value + Math.max(1, (92 - value) * 0.075)));
      setBuildProgressStep((value) => Math.min(buildProgressSteps.length - 1, value + 1));
    }, 850);
    return () => window.clearInterval(timer);
  }, [building, buildProgressSteps.length]);

  useEffect(() => {
    if (!activeTenantSlug || stage !== "upload" || helpOpen || busy || file || prompt.trim()) return;
    const key = `iso-form-builder-help-seen:${activeTenantSlug}`;
    try {
      if (window.sessionStorage.getItem(key) === "1") { helpSeenRef.current = true; return; }
    } catch {
      // If session storage is blocked, still allow the one-time in-page help.
    }
    if (helpSeenRef.current) return;
    let timer: number;
    const showIfIdle = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (document.visibilityState !== "visible") return;
        helpSeenRef.current = true;
        try { window.sessionStorage.setItem(key, "1"); } catch { /* ignore storage restrictions */ }
        setHelpOpen(true);
      }, 10_000);
    };
    showIfIdle();
    window.addEventListener("pointerdown", showIfIdle);
    window.addEventListener("keydown", showIfIdle);
    window.addEventListener("scroll", showIfIdle, true);
    document.addEventListener("visibilitychange", showIfIdle);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", showIfIdle);
      window.removeEventListener("keydown", showIfIdle);
      window.removeEventListener("scroll", showIfIdle, true);
      document.removeEventListener("visibilitychange", showIfIdle);
    };
  }, [activeTenantSlug, busy, file, helpOpen, prompt, stage]);

  function openHelp() {
    helpSeenRef.current = true;
    try { window.sessionStorage.setItem(`iso-form-builder-help-seen:${activeTenantSlug}`, "1"); } catch { /* ignore storage restrictions */ }
    setHelpOpen(true);
  }

  function selectFile(selected: File | null) {
    setError("");
    setHtmlPrototype(null);
    setPromptSummary("");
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
    if (!file) {
      await requestPromptDraft("create");
      return;
    }
    if (!token) {
      setError("Sign in before adding a form.");
      return;
    }
    const buildStartedAt = Date.now();
    setBusy(true);
    setBuilding(true);
    setBuildProgress(5);
    setBuildProgressStep(0);
    setError("");
    setHtmlPrototype(null);
    setPromptSummary("");
    try {
      const body = new FormData();
      body.set("tenantSlug", activeTenantSlug);
      body.set("file", file);
      if (prompt.trim()) body.set("prompt", prompt.trim());
      const response = await fetch(apiUrl("/api/templates/document-rebuild-analyze"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Could not build the form (${response.status}).`);
      const prototype = result.document as Partial<HtmlPrototype> | undefined;
      if (!prototype || typeof prototype.html !== "string" || typeof prototype.title !== "string") {
        throw new Error("The AI response did not include a document draft.");
      }
      setHtmlPrototype({
        title: prototype.title,
        orientation: prototype.orientation === "landscape" ? "landscape" : "portrait",
        html: prototype.html,
        warnings: Array.isArray(prototype.warnings) ? prototype.warnings.filter((warning): warning is string => typeof warning === "string") : [],
      });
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

  async function requestPromptDraft(mode: "create" | "refine") {
    if (!token || !activeTenantSlug) { setError("Sign in before adding a form."); return; }
    const instruction = mode === "create" ? prompt.trim() : refinePrompt.trim();
    if (!instruction) { setError(mode === "create" ? "Describe the form you need." : "Describe the change you want."); return; }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(apiUrl("/api/templates/prompt-draft"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tenantSlug: activeTenantSlug, mode, prompt: instruction, answers: mode === "create" && clarificationQuestions.length ? Object.fromEntries(clarificationQuestions.map((question) => [question.question, clarificationAnswers[question.id] ?? question.defaultValue ?? ""])) : undefined, html: mode === "refine" ? htmlPrototype?.html : undefined }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `AI request failed (${response.status}).`);
      if (result.status === "needs_clarification") {
        const questions = Array.isArray(result.questions) ? result.questions as AiClarificationQuestion[] : [];
        setClarificationQuestions(questions);
        setClarificationAnswers((current) => Object.fromEntries(questions.map((question) => [question.id, current[question.id] ?? question.defaultValue ?? ""])));
        setPromptSummary(typeof result.summary === "string" ? result.summary : "A couple of details will help shape the form.");
        return;
      }
      if (result.status === "rejected") throw new Error(result.suggestion ? `${result.summary} ${result.suggestion}` : result.summary || "Please add more detail about the form.");
      const document = result.document as Partial<HtmlPrototype> | undefined;
      if (!document || typeof document.html !== "string" || typeof document.title !== "string") throw new Error("The AI response did not include a document draft.");
      setHtmlPrototype((current) => ({
        title: document.title || current?.title || "Generated form",
        orientation: document.orientation === "landscape" ? "landscape" : current?.orientation || "portrait",
        html: document.html!,
        warnings: [...new Set([...(current?.warnings || []), ...(Array.isArray(document.warnings) ? document.warnings.filter((warning): warning is string => typeof warning === "string") : [])])],
      }));
      setPromptSummary(typeof result.summary === "string" ? result.summary : "Draft ready. Review it and ask for any changes.");
      setClarificationQuestions([]);
      setStage("review");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not prepare the form draft.");
    } finally { setBusy(false); }
  }

  async function saveDocumentDraft() {
    if (!htmlPrototype || !token || !activeTenantSlug) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(apiUrl("/api/templates/html-document-create"), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ tenantSlug: activeTenantSlug, title: htmlPrototype.title, orientation: htmlPrototype.orientation, html: htmlPrototype.html, categoryId: null }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `Could not save the document (${response.status}).`);
      const tenant = result.tenant as { slug?: unknown; name?: unknown; logoUrl?: unknown } | undefined;
      const cachePayload: AuditTemplatePayload = {
        tenant: {
          slug: typeof tenant?.slug === "string" ? tenant.slug : activeTenantSlug,
          name: typeof tenant?.name === "string" ? tenant.name : activeTenantSlug,
          logoUrl: typeof tenant?.logoUrl === "string" ? tenant.logoUrl : null,
        },
        template: { id: result.templateId, title: result.title, schema: result.schema, updatedAt: result.updatedAt },
      };
      writeAuditTemplateCache(activeTenantSlug, String(result.templateId), cachePayload);
      patchWorkspaceTemplateCaches(user?.id || session?.user?.id || null, activeTenantSlug, {
        id: String(result.templateId),
        title: String(result.title || htmlPrototype.title),
        updatedAt: typeof result.updatedAt === "string" ? result.updatedAt : new Date().toISOString(),
        categoryId: typeof result.categoryId === "string" ? result.categoryId : null,
      });
      // The workspace card can open from the hot cache immediately. Persist the
      // schema for offline use in the background so IndexedDB latency does not
      // hold the user on the save screen in the native app.
      void writeAuditTemplateCacheDurable(activeTenantSlug, String(result.templateId), cachePayload).catch(() => {});
      router.push(workspaceHref(activeTenantSlug));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the document.");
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
            <p className="text-sm text-foreground/60">{stage === "upload" ? "Describe a new document, attach a file, or do both." : "Review and refine the generated draft."}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {stage === "review" && htmlPrototype && <button type="button" disabled={busy || !htmlPrototype.title.trim()} onClick={() => void saveDocumentDraft()} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-[var(--hse-teal)] px-3 text-sm font-semibold text-white disabled:opacity-50 sm:h-10 sm:px-4">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{busy ? "Saving…" : "Save document"}</button>}
          <button type="button" onClick={() => router.push(workspaceHref(activeTenantSlug || tenantSlug))} className="inline-flex h-9 items-center gap-2 rounded-lg border border-foreground/15 px-3 text-sm hover:bg-foreground/[0.04]"><ArrowLeft className="h-4 w-4" /><span className="hidden sm:inline">Workspace</span></button>
        </div>
      </header>

      {stage === "upload" ? (
        <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 rounded-2xl border border-foreground/10 bg-background p-4 shadow-sm sm:p-6">
          <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">Create a form with AI</h2><p className="mt-1 text-sm text-foreground/55">Describe what you need, attach a file, or combine both.</p></div><button type="button" onClick={openHelp} aria-label="What can I do here?" className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-foreground/20 text-foreground/70 hover:bg-foreground/[0.04]"><CircleHelp className="h-4 w-4" /></button></div>
          <div className="overflow-hidden rounded-2xl border border-foreground/30 bg-background shadow-sm focus-within:border-[var(--hse-teal)] focus-within:ring-2 focus-within:ring-[var(--hse-teal)]/15">
            <label className="sr-only" htmlFor="form-prompt">Describe the form you need or explain your attached document</label>
            <textarea id="form-prompt" value={prompt} onChange={(event) => { setPrompt(event.target.value); setClarificationQuestions([]); setClarificationAnswers({}); }} maxLength={2000} rows={5} placeholder="What form would you like to create? You can also attach a PDF or photo and tell us what to focus on." className="w-full resize-y border-0 bg-transparent px-4 pt-4 text-sm outline-none placeholder:text-foreground/40 focus:ring-0" />
            {file && <div className="mx-4 mb-3 inline-flex max-w-full items-center gap-2 rounded-lg border border-foreground/10 bg-foreground/[0.025] px-3 py-2 text-xs"><FileUp className="h-4 w-4 shrink-0 text-[var(--hse-teal)]" /><span className="min-w-0 truncate">{file.name}</span><span className="shrink-0 text-foreground/45">{(file.size / (1024 * 1024)).toFixed(1)} MB</span><button type="button" aria-label="Remove attachment" onClick={() => selectFile(null)} className="ml-1 rounded p-1 text-foreground/55 hover:bg-foreground/10"><X className="h-3.5 w-3.5" /></button></div>}
            {clarificationQuestions.length > 0 && <div className="mx-4 mb-3 space-y-3 rounded-xl border border-[var(--hse-teal)]/25 bg-[color-mix(in_srgb,var(--hse-teal)_3%,white)] p-4"><p className="text-sm font-semibold">A few details first</p>{promptSummary && <p className="text-xs text-foreground/60">{promptSummary}</p>}{clarificationQuestions.map((question) => <label key={question.id} className="block text-sm font-medium">{question.question}{question.hint && <span className="mt-1 block text-xs font-normal text-foreground/55">{question.hint}</span>}{question.inputType === "choice" && question.options?.length ? <select value={clarificationAnswers[question.id] || question.defaultValue || ""} onChange={(event) => setClarificationAnswers((current) => ({ ...current, [question.id]: event.target.value }))} className="mt-1 h-10 w-full rounded-lg border border-foreground/15 bg-background px-3 font-normal"><option value="">Choose an answer</option>{question.options.map((option) => <option key={option} value={option}>{option}</option>)}</select> : <input type={question.inputType === "number" ? "number" : "text"} value={clarificationAnswers[question.id] ?? question.defaultValue ?? ""} onChange={(event) => setClarificationAnswers((current) => ({ ...current, [question.id]: event.target.value }))} className="mt-1 h-10 w-full rounded-lg border border-foreground/15 bg-background px-3 font-normal" />}</label>)}</div>}
            <div className="flex items-center justify-between gap-3 border-t border-foreground/10 px-3 py-2.5">
              <div className="flex items-center gap-2"><label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm text-foreground/65 hover:bg-foreground/[0.05]" title="Attach a PDF or photo"><Paperclip className="h-4 w-4" /><span className="hidden sm:inline">{file ? "Replace file" : "Attach PDF or photo"}</span><input className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" onChange={(event) => selectFile(event.target.files?.[0] || null)} /></label><label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg px-3 text-sm text-foreground/65 hover:bg-foreground/[0.05]" title="Take a photo of a form"><Camera className="h-4 w-4" /><span className="hidden sm:inline">Take photo</span><input className="sr-only" type="file" accept="image/*" capture="environment" onChange={(event) => selectFile(event.target.files?.[0] || null)} /></label></div>
              <button type="button" disabled={busy || (!file && !prompt.trim())} onClick={() => void buildForm()} className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-foreground px-4 text-sm font-semibold text-background disabled:opacity-40">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <WandSparkles className="h-4 w-4" />}{busy ? file ? "Building form…" : "Creating form…" : clarificationQuestions.length ? "Continue" : "Create form"}</button>
            </div>
          </div>
          <div className="flex flex-col gap-1 text-xs text-foreground/55 sm:flex-row sm:items-center sm:justify-between"><span>PDF, JPG, or PNG · Up to 10 MB</span><span>AI will ask if an important detail is unclear. Review before saving.</span></div>
          {building && <div role="status" aria-live="polite" className="overflow-hidden rounded-xl border border-foreground/10 bg-foreground/[0.025] p-4">
            <div className="flex items-center justify-between gap-3 text-sm"><span className="font-medium">{buildProgressSteps[buildProgressStep]}…</span><span className="text-xs tabular-nums text-foreground/50">{Math.round(buildProgress)}%</span></div>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-foreground/10"><div className="h-full rounded-full bg-[var(--hse-teal)] transition-[width] duration-700 ease-out" style={{ width: `${buildProgress}%` }}><div className="h-full w-1/3 animate-pulse rounded-full bg-white/50" /></div></div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-[11px] text-foreground/50">{buildProgressSteps.map((step, index) => <span key={step} className={index <= buildProgressStep ? "text-[var(--hse-teal)]" : ""}>{step}</span>)}</div>
          </div>}
        </section>
      ) : htmlPrototype ? (
        <div className="grid items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_320px]">
          <section className="min-w-0 overflow-hidden rounded-xl bg-foreground/[0.035] p-2 sm:p-4">
            <RestrictedHtmlPreview html={htmlPrototype.html} title={htmlPrototype.title} orientation={htmlPrototype.orientation} />
            {htmlPrototype.warnings.length > 0 && <ul className="mt-3 list-disc rounded-lg border border-amber-300 bg-amber-50 p-3 pl-7 text-sm text-amber-950">{htmlPrototype.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
          </section>
          <aside className="space-y-4 rounded-xl border border-foreground/10 bg-background p-4 2xl:sticky 2xl:top-16">
            <div><h2 className="font-semibold">Review document</h2><p className="mt-1 text-xs text-foreground/55">Save the draft to make it available in your workspace.</p></div>
            {promptSummary && <p className="rounded-lg bg-foreground/[0.035] px-3 py-2 text-sm text-foreground/65">{promptSummary}</p>}
            <label className="block text-sm font-medium">Form name<input value={htmlPrototype.title} onChange={(event) => setHtmlPrototype((current) => current ? { ...current, title: event.target.value } : current)} maxLength={250} className="mt-1 h-10 w-full rounded-lg border border-foreground/20 bg-background px-3 font-normal" /></label>
            <fieldset className="rounded-lg border border-foreground/10 p-3"><legend className="px-1 text-xs font-medium text-foreground/65">Page orientation</legend><div className="grid grid-cols-2 gap-2">{(["portrait", "landscape"] as const).map((orientation) => <button key={orientation} type="button" aria-pressed={htmlPrototype.orientation === orientation} onClick={() => setHtmlPrototype((current) => current ? { ...current, orientation } : current)} className={`h-9 rounded-md border px-3 text-sm capitalize ${htmlPrototype.orientation === orientation ? "border-[var(--hse-teal)] bg-[color-mix(in_srgb,var(--hse-teal)_7%,white)] font-semibold text-[var(--hse-teal)]" : "border-foreground/15 text-foreground/65"}`}>{orientation}</button>)}</div><p className="mt-2 text-xs text-foreground/55">Choose the page direction that gives the document enough room. This setting is saved with the form and used when creating its PDF.</p></fieldset>
            <div className="rounded-lg bg-foreground/[0.035] px-3 py-2 text-xs text-foreground/60">{htmlPrototype.warnings.length ? `${htmlPrototype.warnings.length} review notes` : "No AI review notes"}</div>
            <label className="block text-sm font-medium">Ask AI to edit this draft<textarea value={refinePrompt} onChange={(event) => setRefinePrompt(event.target.value)} maxLength={2000} rows={4} placeholder="Add a document number block in the header." className="mt-1 w-full resize-y rounded-lg border border-foreground/20 bg-background p-3 font-normal" /></label>
            <button type="button" disabled={busy || !refinePrompt.trim()} onClick={() => void requestPromptDraft("refine")} className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-foreground/20 text-sm font-medium disabled:opacity-45">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}{busy ? "Updating draft…" : "Apply change"}</button>
            <button type="button" disabled={busy} onClick={() => { setStage("upload"); setHtmlPrototype(null); setError(""); }} className="h-10 w-full rounded-xl border border-foreground/15 px-3 text-sm text-foreground/70 hover:bg-foreground/[0.04]">Create another draft</button>
          </aside>
        </div>
      ) : null}

      {helpOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setHelpOpen(false); }}><section role="dialog" aria-modal="true" aria-labelledby="form-ai-help-title" className="w-full max-w-lg rounded-2xl border border-foreground/10 bg-background p-5 shadow-xl sm:p-6"><div className="flex items-start justify-between gap-4"><div><h2 id="form-ai-help-title" className="text-lg font-semibold">What can I do here?</h2><p className="mt-1 text-sm text-foreground/60">You can start from an idea or from a form you already use.</p></div><button type="button" aria-label="Close help" onClick={() => setHelpOpen(false)} className="rounded-lg p-2 text-foreground/55 hover:bg-foreground/[0.05]"><X className="h-4 w-4" /></button></div><ul className="mt-5 space-y-3 text-sm"><li className="rounded-xl bg-foreground/[0.035] p-3"><strong className="block">Describe a new form</strong><span className="mt-1 block text-foreground/60">Tell AI what it is for and what people should record. If something important is unclear, it will ask a few short questions.</span></li><li className="rounded-xl bg-foreground/[0.035] p-3"><strong className="block">Use an existing form</strong><span className="mt-1 block text-foreground/60">Attach a PDF or image, or take a photo. AI will rebuild the printed structure as an editable form.</span></li><li className="rounded-xl bg-foreground/[0.035] p-3"><strong className="block">Do both</strong><span className="mt-1 block text-foreground/60">Attach your form and add instructions, such as “keep the header details” or “add a corrective action section.”</span></li></ul><p className="mt-4 text-xs text-foreground/50">You can review the generated draft and ask for changes.</p><button type="button" onClick={() => setHelpOpen(false)} className="mt-5 h-10 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background">Got it</button></section></div>}
      {error && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setError(""); }}><section role="alertdialog" aria-modal="true" aria-labelledby="form-builder-error-title" className="w-full max-w-md rounded-2xl border border-red-200 bg-background p-5 shadow-2xl sm:p-6"><div className="flex items-start justify-between gap-4"><div><h2 id="form-builder-error-title" className="font-semibold text-red-800">Something needs attention</h2><p className="mt-2 text-sm text-foreground/75">{error}</p></div><button type="button" aria-label="Dismiss message" onClick={() => setError("")} className="rounded-lg p-2 text-foreground/55 hover:bg-foreground/[0.05]"><X className="h-4 w-4" /></button></div><button type="button" autoFocus onClick={() => setError("")} className="mt-5 h-10 w-full rounded-xl bg-foreground px-4 text-sm font-semibold text-background">Got it</button></section></div>}
    </main>
  );
}
