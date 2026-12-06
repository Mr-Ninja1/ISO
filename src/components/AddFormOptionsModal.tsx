"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, FileUp, LibraryBig, X } from "lucide-react";

type CategorySummary = { id: string; name: string };

export function AddFormOptionsModal({
  open,
  onClose,
  categories,
  defaultCategoryId,
  onAddFromTemplates,
  onUploadDocument,
}: {
  open: boolean;
  onClose: () => void;
  categories: CategorySummary[];
  defaultCategoryId: string | null;
  onAddFromTemplates: (categoryId: string | null) => void;
  onUploadDocument: (categoryId: string | null) => void;
}) {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(defaultCategoryId);

  useEffect(() => {
    if (open) setSelectedCategoryId(defaultCategoryId);
  }, [open, defaultCategoryId]);

  const categoryOptions = useMemo(() => categories.map((category) => ({ value: category.id, label: category.name })), [categories]);
  if (!open) return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-foreground/25" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby="add-form-title" className="relative w-full max-w-lg rounded-2xl border border-foreground/15 bg-background p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="add-form-title" className="text-lg font-semibold">Add a form</h2>
            <p className="mt-1 text-sm text-foreground/65">Upload a form your team uses, or choose one from the library.</p>
          </div>
          <button type="button" className="rounded-lg border border-foreground/15 p-2" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <label className="mt-5 block text-sm font-medium">
          Save in folder
          <span className="relative mt-1 block">
            <select className="h-11 w-full appearance-none rounded-lg border border-foreground/15 bg-background px-3 pr-10" value={selectedCategoryId ?? ""} onChange={(event) => setSelectedCategoryId(event.target.value || null)}>
              <option value="">My forms</option>
              {categoryOptions.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-foreground/55" />
          </span>
        </label>

        <div className="mt-5 grid gap-2">
          <button type="button" className="flex min-h-16 items-center gap-3 rounded-xl bg-foreground px-3 text-left text-background" onClick={() => onUploadDocument(selectedCategoryId)}>
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15"><FileUp className="h-5 w-5" /></span>
            <span><span className="block text-sm font-semibold">Build from a document</span><span className="block text-xs text-background/75">Upload a PDF or photo, review it, then add it to your workspace.</span></span>
          </button>
          <button type="button" className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-foreground/15 px-4 text-sm font-medium hover:bg-foreground/[0.04]" onClick={() => onAddFromTemplates(selectedCategoryId)}>
            <LibraryBig className="h-4 w-4" />
            Choose from form library
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
