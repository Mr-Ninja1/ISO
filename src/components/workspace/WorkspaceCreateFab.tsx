"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { FilePlus2, FolderPlus, Plus, X } from "lucide-react";

type Props = {
  canCreateForm: boolean;
  canCreateFolder: boolean;
  onAddForm: () => void;
  onAddFolder: () => void;
};

export function WorkspaceCreateFab({ canCreateForm, canCreateFolder, onAddForm, onAddFolder }: Props) {
  const [open, setOpen] = useState(false);
  const enabled = canCreateForm || canCreateFolder;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!enabled) return null;

  return (
    <>
      {open && createPortal(
        <>
          <button type="button" aria-label="Close create menu" className="fixed inset-0 cursor-default" style={{ zIndex: 430 }} onClick={() => setOpen(false)} />
          <div role="menu" aria-label="Create in workspace" className="fixed right-6 bottom-[calc(8.5rem+env(safe-area-inset-bottom))] z-[431] w-64 rounded-2xl border border-foreground/15 bg-background p-2 shadow-xl sm:bottom-[calc(5.5rem+env(safe-area-inset-bottom))] sm:right-6">
            <div className="px-3 py-2 text-xs font-medium text-foreground/55">Add to your workspace</div>
            {canCreateFolder && (
              <button type="button" role="menuitem" onClick={() => { setOpen(false); onAddFolder(); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-foreground/5">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-900"><FolderPlus className="h-4 w-4" /></span>
                <span><span className="block text-sm font-medium">New folder</span><span className="block text-xs text-foreground/60">Group related forms together</span></span>
              </button>
            )}
            {canCreateForm && (
              <button type="button" role="menuitem" onClick={() => { setOpen(false); onAddForm(); }} className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left hover:bg-foreground/5">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-sky-100 text-sky-900"><FilePlus2 className="h-4 w-4" /></span>
                <span><span className="block text-sm font-medium">Add a form</span><span className="block text-xs text-foreground/60">Upload a document or create one</span></span>
              </button>
            )}
          </div>
        </>, document.body
      )}
      <button
        type="button"
        aria-label={open ? "Close create menu" : "Add a folder or form"}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-20 z-[432] inline-flex h-14 w-14 items-center justify-center rounded-full bg-[var(--hse-teal)] text-white shadow-lg shadow-black/20 transition hover:scale-105 hover:brightness-110 focus:outline-none focus:ring-4 focus:ring-[var(--hse-teal)]/25 sm:bottom-[calc(1.25rem+env(safe-area-inset-bottom))] sm:right-24"
      >
        {open ? <X className="h-6 w-6" /> : <Plus className="h-7 w-7" />}
      </button>
    </>
  );
}
