"use client";

import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { FolderPlus, Loader2, X } from "lucide-react";

export function CreateFolderModal({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string) => Promise<string | null>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName("");
      setError("");
    }
  }, [open]);

  if (!open) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = name.trim().replace(/\s+/g, " ");
    if (!normalized) {
      setError("Enter a folder name.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await onCreate(normalized);
      if (result) setError(result);
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[440] flex items-center justify-center p-4" role="presentation">
      <button type="button" aria-label="Close new folder dialog" disabled={busy} onClick={onClose} className="absolute inset-0 bg-black/35 disabled:cursor-wait" />
      <form onSubmit={(event) => void submit(event)} className="relative w-full max-w-md rounded-2xl border border-foreground/15 bg-background p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-900"><FolderPlus className="h-5 w-5" /></span>
            <div>
              <h2 className="text-lg font-semibold">Create a folder</h2>
              <p className="mt-1 text-sm text-foreground/65">Folders help keep related forms together.</p>
            </div>
          </div>
          <button type="button" aria-label="Close" disabled={busy} onClick={onClose} className="rounded-lg p-2 hover:bg-foreground/5 disabled:opacity-50"><X className="h-4 w-4" /></button>
        </div>
        <label className="mt-5 block text-sm font-medium" htmlFor="new-workspace-folder-name">Folder name</label>
        <input id="new-workspace-folder-name" autoFocus maxLength={80} value={name} onChange={(event) => setName(event.target.value)} placeholder="For example, Inspections" className="mt-1 h-11 w-full rounded-lg border border-foreground/20 bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--hse-teal)]/30" disabled={busy} />
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="h-10 rounded-lg border border-foreground/20 px-4 text-sm">Cancel</button>
          <button type="submit" disabled={busy || !name.trim()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50">{busy && <Loader2 className="h-4 w-4 animate-spin" />}Create folder</button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
