"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";
import { isCapacitorNativeApp } from "@/lib/capacitor/runtime";

export function SubmittedPdfPreview({ url }: { url: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    let loadingTask: PDFDocumentLoadingTask | null = null;
    const renders: RenderTask[] = [];

    async function render() {
      try {
        setError("");
        const response = await fetch(url);
        if (!response.ok) throw new Error("Could not read the submitted PDF.");
        const bytes = new Uint8Array(await response.arrayBuffer());
        const native = isCapacitorNativeApp();
        // Android System WebView is more reliable with PDF.js's legacy build.
        // Keep the modern build for desktop browsers.
        const pdfjsModuleUrl = new URL(native ? "/pdf.legacy.mjs" : "/pdf.mjs", window.location.origin).href;
        const pdfjs = await import(/* webpackIgnore: true */ pdfjsModuleUrl) as typeof import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          native ? "/pdf.legacy.worker.min.mjs" : "/pdf.worker.min.mjs",
          window.location.origin,
        ).href;
        loadingTask = pdfjs.getDocument({ data: bytes });
        const pdf = await loadingTask.promise;
        if (!active || !hostRef.current) return;

        const host = hostRef.current;
        host.replaceChildren();
        // Render above CSS resolution so browser zoom/display scaling does not
        // soften text. CSS still fits each PDF page to the available viewer width.
        // Keep native WebView memory bounded for multi-page PDFs while still
        // rendering above CSS resolution. Desktop browsers can use denser canvases.
        const renderScale = native
          ? Math.min(2, Math.max(1.5, (window.devicePixelRatio || 1) * 1.25))
          : Math.min(3, Math.max(2, (window.devicePixelRatio || 1) * 2));
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          if (!active) return;
          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1 });
          const canvas = window.document.createElement("canvas");
          const context = canvas.getContext("2d");
          if (!context) continue;
          canvas.width = Math.ceil(viewport.width * renderScale);
          canvas.height = Math.ceil(viewport.height * renderScale);
          canvas.style.width = "100%";
          canvas.style.height = "auto";
          canvas.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
          canvas.style.objectFit = "contain";
          canvas.className = "block h-auto w-full bg-white shadow-sm";
          host.append(canvas);
          const task = page.render({
            canvas,
            canvasContext: context,
            viewport: page.getViewport({ scale: renderScale }),
          });
          renders.push(task);
          await task.promise;
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "Could not display the submitted PDF.");
      }
    }

    void render();
    return () => {
      active = false;
      for (const task of renders) task.cancel();
      void loadingTask?.destroy();
    };
  }, [url]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-3">
      {error ? <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error} Use Download PDF to open it on this device.</p> : null}
      <div ref={hostRef} className="flex flex-col gap-3" />
    </div>
  );
}
