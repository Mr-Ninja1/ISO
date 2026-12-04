"use client";

import { useEffect } from "react";
import { ArrowRight, FileUp, Sparkles, X } from "lucide-react";

export function WorkspaceTourModal({
  open,
  onClose,
  onCreateFirstForm,
}: {
  open: boolean;
  onClose: () => void;
  onCreateFirstForm: () => void;
}) {
  useEffect(() => {
    if (!open) return;

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-4">
      <button
        type="button"
        className="absolute inset-0 bg-slate-950/35 backdrop-blur-sm"
        aria-label="Close workspace welcome"
        onClick={onClose}
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="workspace-tour-title"
        className="relative max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-foreground/15 bg-background p-5 shadow-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 rounded-full bg-[color-mix(in_srgb,var(--hse-teal)_8%,white)] px-3 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--hse-teal)]">
              <Sparkles className="h-3.5 w-3.5" />
              Workspace ready
            </div>
            <h2 id="workspace-tour-title" className="mt-3 text-xl font-semibold tracking-tight">
              Let’s add your first form
            </h2>
            <p className="mt-2 text-sm leading-6 text-foreground/70">
              Your workspace is ready, but it doesn’t have any forms yet. Start with a document your team already uses, or describe what you need and let AI draft a form for you.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg border border-foreground/15 p-2 text-foreground/60 hover:bg-foreground/5"
            aria-label="Close"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 rounded-xl border border-foreground/10 bg-foreground/[0.025] p-3.5">
          <p className="text-sm font-medium text-foreground">Choose how to get started</p>
          <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
            <div className="flex items-start gap-2.5 rounded-lg bg-background p-3 text-sm text-foreground/70">
              <FileUp className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hse-teal)]" />
              <span>Upload an existing form as a PDF or photo.</span>
            </div>
            <div className="flex items-start gap-2.5 rounded-lg bg-background p-3 text-sm text-foreground/70">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--hse-teal)]" />
              <span>Describe the checks you need and have AI create a draft.</span>
            </div>
          </div>
          <p className="mt-2.5 text-xs leading-5 text-foreground/55">
            You can review and edit the form before saving. Categories can be added later.
          </p>
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-11 rounded-xl border border-foreground/15 px-4 text-sm font-medium text-foreground/70 hover:bg-foreground/[0.04]"
          >
            I’ll do this later
          </button>
          <button
            type="button"
            onClick={onCreateFirstForm}
            className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[var(--hse-teal)] px-4 text-sm font-semibold text-white shadow-sm transition hover:brightness-95"
          >
            Open form builder
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
