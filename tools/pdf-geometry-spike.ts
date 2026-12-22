import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { extractPdfGeometry } from "@/lib/documents/pdfGeometry";
import { buildGeometryCandidates, buildGeometryGridCandidates } from "@/lib/documents/geometryCandidates";

async function main() {
  const source = process.argv[2];
  if (!source) {
    throw new Error("Usage: npx tsx tools/pdf-geometry-spike.ts <pdf-path>");
  }

  const geometry = await extractPdfGeometry(new Uint8Array(await readFile(resolve(source))));
  console.log(JSON.stringify({ stats: geometry.stats, pages: geometry.pages.map((page) => ({
    page: page.page,
    widthPt: page.widthPt,
    heightPt: page.heightPt,
    textItems: page.text.length,
    lineSegments: page.lines.length,
    shapes: page.shapes.length,
    candidates: buildGeometryCandidates(page).length,
    grids: buildGeometryGridCandidates(page),
    lineSample: page.lines.slice(0, 40),
    shapeSample: page.shapes.slice(0, 40),
    candidateSample: buildGeometryCandidates(page).slice(0, 12),
    textSample: page.text.slice(0, 12).map((item) => ({ text: item.text, box: item.box })),
    allText: page.text.map((item) => ({ text: item.text, box: item.box })),
    shapeKinds: page.shapes.reduce<Record<string, number>>((counts, shape) => {
      counts[shape.kind] = (counts[shape.kind] || 0) + 1;
      return counts;
    }, {}),
  })) }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
