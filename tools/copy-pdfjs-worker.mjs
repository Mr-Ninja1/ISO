#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sources = [
  [path.join(root, "node_modules", "pdfjs-dist", "build", "pdf.mjs"), "pdf.mjs"],
  [path.join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs"), "pdf.worker.min.mjs"],
  [path.join(root, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.mjs"), "pdf.legacy.mjs"],
  [path.join(root, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs"), "pdf.legacy.worker.min.mjs"],
];
const destinationDir = path.join(root, "public");

for (const [source, fileName] of sources) {
  if (!fs.existsSync(source)) {
    throw new Error(`PDF.js asset not found at ${source}. Install dependencies before building.`);
  }
  fs.mkdirSync(destinationDir, { recursive: true });
  fs.copyFileSync(source, path.join(destinationDir, fileName));
  console.log(`[pdfjs-worker] Copied ${fileName} to public.`);
}
