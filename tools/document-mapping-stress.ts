import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvConfig } from "@next/env";
import { mapPdfDocument } from "@/lib/documents/documentAi";
import { buildGeometryGridCandidates } from "@/lib/documents/geometryCandidates";
import { extractPdfGeometry } from "@/lib/documents/pdfGeometry";
import { validateDocumentTemplate } from "@/lib/documents/documentSchema";

const EXPECTED_CELLS: Record<string, number> = {
  "QF-TMP-07": 297,
  "QF-VIS-12": 200,
  "QF-TRN-08": 154,
  "QF-CHK-10": 132,
};
const EXPECTED_GRIDS: Record<string, string[]> = {
  "QF-TMP-07": ["27x11"],
  "QF-VIS-12": ["25x8"],
  "QF-TRN-08": ["22x7"],
  "QF-CHK-10": ["22x6"],
  "QF-QST-09": [],
  "QF-AUD-13": ["16x7", "8x7", "4x5"],
  "QF-RSK-11": ["8x13"],
};

async function main() {
  loadEnvConfig(process.cwd());
  const fixtureDir = process.argv[2];
  if (!fixtureDir) throw new Error("Usage: npx tsx tools/document-mapping-stress.ts <blank-fixture-folder>");
  const fixturePrefix = process.argv[3];
  const files = (await readdir(resolve(fixtureDir))).filter((name) => name.toLowerCase().endsWith(".pdf") && (!fixturePrefix || name.startsWith(fixturePrefix))).sort();
  const failures: string[] = [];
  for (const name of files) {
    const bytes = new Uint8Array(await readFile(resolve(fixtureDir, name)));
    const geometry = await extractPdfGeometry(bytes);
    const grids = geometry.pages.flatMap((page) => buildGeometryGridCandidates(page));
    const gridSummary = grids.map((grid) => `${grid.rows}x${grid.columns.length}`);
    const fixtureExpectation = Object.entries(EXPECTED_GRIDS).find(([prefix]) => name.startsWith(prefix));
    if (fixtureExpectation) {
      const expected = [...fixtureExpectation[1]].sort();
      const actual = [...gridSummary].sort();
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: detected grids [${gridSummary.join(", ")}], expected [${expected.join(", ")}]`);
    }
    const file = new File([bytes], name, { type: "application/pdf" });
    try {
      const mapping = await mapPdfDocument(file, geometry, createHash("sha256").update(bytes).digest("hex"));
      validateDocumentTemplate(mapping.template);
      const actualCells = mapping.template.tables.reduce((sum, table) => sum + table.rows * table.columns.length, 0);
      const expected = Object.entries(EXPECTED_CELLS).find(([prefix]) => name.startsWith(prefix));
      if (expected && actualCells < expected[1]) failures.push(`${name}: mapped ${actualCells} cells, expected at least ${expected[1]}`);
      console.log(JSON.stringify({ file: name, pages: geometry.pages.length, grids: gridSummary, fields: mapping.template.fields.length, ...(name.startsWith("QF-AUD-13") ? { placementSample: mapping.template.fields.filter((field) => /audit date|meeting date/i.test(field.label)).map((field) => ({ label: field.label, box: field.box })) } : {}), tables: mapping.template.tables.map((table) => ({ rows: table.rows, columns: table.columns.length, cells: table.rows * table.columns.length })), actualCells, reviewNotes: mapping.reviewNotes.length }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "mapping failed";
      failures.push(`${name}: ${message}`);
      console.error(JSON.stringify({ file: name, grids: gridSummary, error: message.slice(0, 650) }));
    }
  }
  if (failures.length) {
    console.error("Mapping stress failures:\n" + failures.join("\n"));
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
