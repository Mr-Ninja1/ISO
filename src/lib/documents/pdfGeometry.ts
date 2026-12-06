import type { NormalizedBox } from "@/types/documentForms";

export type PdfTextGeometry = {
  text: string;
  box: NormalizedBox;
  fontSizePt: number;
  fontName: string;
};

export type PdfShapeGeometry = {
  kind: "stroke" | "fill" | "fill-stroke";
  box: NormalizedBox;
  pathCommands: number;
};

export type PdfLineGeometry = {
  start: [number, number];
  end: [number, number];
};

export type PdfAnnotationGeometry = {
  box: NormalizedBox;
  kind: "cell" | "checkbox";
  label: string;
};

export type PdfPageGeometry = {
  page: number;
  widthPt: number;
  heightPt: number;
  text: PdfTextGeometry[];
  shapes: PdfShapeGeometry[];
  lines: PdfLineGeometry[];
  pathBoxes: NormalizedBox[];
  annotations: PdfAnnotationGeometry[];
  imageCount: number;
};

export type PdfGeometry = {
  pages: PdfPageGeometry[];
  stats: {
    pageCount: number;
    textItems: number;
    shapes: number;
    images: number;
  };
};

type Point = [number, number];
type Matrix = [number, number, number, number, number, number];

export function normalizePdfBox(
  bounds: readonly [number, number, number, number],
  pageWidth: number,
  pageHeight: number,
): NormalizedBox | null {
  const [x0, y0, x1, y1] = bounds;
  if (![x0, y0, x1, y1, pageWidth, pageHeight].every(Number.isFinite) || pageWidth <= 0 || pageHeight <= 0 || x1 <= x0 || y1 <= y0) {
    return null;
  }
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const box: NormalizedBox = [clamp(x0 / pageWidth), clamp(y0 / pageHeight), clamp(x1 / pageWidth), clamp(y1 / pageHeight)];
  return box[2] > box[0] && box[3] > box[1] ? box : null;
}

function multiplyMatrices(left: Matrix, right: Matrix): Matrix {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

function transformPoint(matrix: Matrix, x: number, y: number): Point {
  return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
}

function boxFromPoints(points: Point[], width: number, height: number): NormalizedBox | null {
  if (!points.length) return null;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  return normalizePdfBox([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], width, height);
}

function getPdfBounds(raw: unknown): [number, number, number, number] | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<number, unknown>;
  const bounds = [value[0], value[1], value[2], value[3]].map(Number);
  if (!bounds.every(Number.isFinite)) return null;
  return bounds as [number, number, number, number];
}

function collectPathLines(
  raw: unknown,
  viewport: { width: number; height: number; convertToViewportPoint(x: number, y: number): number[] },
  transform: Matrix,
  lines: PdfLineGeometry[],
  pathBoxes: NormalizedBox[],
) {
  const pathBuffer = Array.isArray(raw) ? raw[0] : raw;
  if (!(pathBuffer instanceof Float32Array)) return;
  let offset = 0;
  let current: Point | null = null;
  let subpathStart: Point | null = null;
  let subpathPoints: Point[] = [];
  let hasCurve = false;
  const add = (from: Point, to: Point) => {
    const pageFrom = transformPoint(transform, from[0], from[1]);
    const pageTo = transformPoint(transform, to[0], to[1]);
    const a = viewport.convertToViewportPoint(pageFrom[0], pageFrom[1]);
    const b = viewport.convertToViewportPoint(pageTo[0], pageTo[1]);
    const start: [number, number] = [a[0]! / viewport.width, a[1]! / viewport.height];
    const end: [number, number] = [b[0]! / viewport.width, b[1]! / viewport.height];
    if ([...start, ...end].every(Number.isFinite)) lines.push({ start, end });
  };

  while (offset < pathBuffer.length) {
    const operation = pathBuffer[offset++];
    if (operation === 0 || operation === 1) {
      if (offset + 1 >= pathBuffer.length) break;
      const point: Point = [pathBuffer[offset++]!, pathBuffer[offset++]!];
      if (operation === 0) {
        current = point;
        subpathStart = point;
        subpathPoints = [point];
        hasCurve = false;
      } else if (current) {
        add(current, point);
        current = point;
        subpathPoints.push(point);
      }
    } else if (operation === 2) {
      if (offset + 5 >= pathBuffer.length) break;
      const point: Point = [pathBuffer[offset + 4]!, pathBuffer[offset + 5]!];
      offset += 6;
      current = point;
      hasCurve = true;
    } else if (operation === 3) {
      if (offset + 3 >= pathBuffer.length) break;
      const point: Point = [pathBuffer[offset + 2]!, pathBuffer[offset + 3]!];
      offset += 4;
      current = point;
      hasCurve = true;
    } else if (operation === 4 && current && subpathStart) {
      add(current, subpathStart);
      current = subpathStart;
      subpathPoints.push(subpathStart);
      if (!hasCurve && subpathPoints.length >= 4) {
        const viewportPoints = subpathPoints.map(([x, y]) => {
          const transformed = transformPoint(transform, x, y);
          return viewport.convertToViewportPoint(transformed[0], transformed[1]);
        });
        const xs = [...new Set(viewportPoints.map(([x]) => Math.round(x! * 1000)))];
        const ys = [...new Set(viewportPoints.map(([, y]) => Math.round(y! * 1000)))];
        if (xs.length === 2 && ys.length === 2) {
          const xValues = viewportPoints.map(([x]) => x!);
          const yValues = viewportPoints.map(([, y]) => y!);
          const box = normalizePdfBox(
            [Math.min(...xValues), Math.min(...yValues), Math.max(...xValues), Math.max(...yValues)],
            viewport.width,
            viewport.height,
          );
          if (box) pathBoxes.push(box);
        }
      }
    }
  }
}

/** Extract text runs and vector path bounds from digital PDFs using PDF.js. */
export async function extractPdfGeometry(bytes: Uint8Array): Promise<PdfGeometry> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({ data: bytes.slice(), verbosity: pdfjs.VerbosityLevel.ERRORS });
  const document = await loadingTask.promise;
  const pages: PdfPageGeometry[] = [];

  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      const text: PdfTextGeometry[] = [];

      for (const item of textContent.items) {
        if (!("str" in item) || !item.str.trim() || !Array.isArray(item.transform)) continue;
        const transform = multiplyMatrices(viewport.transform as Matrix, item.transform as Matrix);
        const horizontalLength = Math.hypot(transform[0], transform[1]) || 1;
        const verticalLength = Math.hypot(transform[2], transform[3]) || item.height || 1;
        const width = Math.max(0, item.width * viewport.scale);
        const horizontal: Point = [transform[0] / horizontalLength * width, transform[1] / horizontalLength * width];
        const vertical: Point = [transform[2] / verticalLength * verticalLength, transform[3] / verticalLength * verticalLength];
        const origin: Point = [transform[4], transform[5]];
        const corners: Point[] = [
          origin,
          [origin[0] + horizontal[0], origin[1] + horizontal[1]],
          [origin[0] + vertical[0], origin[1] + vertical[1]],
          [origin[0] + horizontal[0] + vertical[0], origin[1] + horizontal[1] + vertical[1]],
        ];
        const box = boxFromPoints(corners, viewport.width, viewport.height);
        if (!box) continue;
        text.push({
          text: item.str.trim(),
          box,
          fontSizePt: Number.isFinite(item.height) ? item.height : verticalLength,
          fontName: item.fontName || "unknown",
        });
      }

      const operatorList = await page.getOperatorList();
      const shapes: PdfShapeGeometry[] = [];
      const lines: PdfLineGeometry[] = [];
      const pathBoxes: NormalizedBox[] = [];
      const annotations: PdfAnnotationGeometry[] = [];
      const transformStack: Matrix[] = [];
      let currentTransform: Matrix = [1, 0, 0, 1, 0, 0];
      for (const annotation of await page.getAnnotations({ intent: "display" })) {
        if (annotation.subtype !== "Widget" || !Array.isArray(annotation.rect) || annotation.rect.length !== 4) continue;
        const rect = viewport.convertToViewportRectangle(annotation.rect) as [number, number, number, number];
        const box = normalizePdfBox(
          [Math.min(rect[0], rect[2]), Math.min(rect[1], rect[3]), Math.max(rect[0], rect[2]), Math.max(rect[1], rect[3])],
          viewport.width,
          viewport.height,
        );
        if (!box) continue;
        annotations.push({
          box,
          kind: annotation.fieldType === "Btn" ? "checkbox" : "cell",
          label: typeof annotation.fieldName === "string" ? annotation.fieldName : "",
        });
      }
      let imageCount = 0;
      for (let index = 0; index < operatorList.fnArray.length; index += 1) {
        const operation = operatorList.fnArray[index];
        const args = operatorList.argsArray[index] as unknown[] | undefined;
        if (operation === pdfjs.OPS.save) {
          transformStack.push([...currentTransform] as Matrix);
          continue;
        }
        if (operation === pdfjs.OPS.restore) {
          currentTransform = transformStack.pop() || [1, 0, 0, 1, 0, 0];
          continue;
        }
        if (operation === pdfjs.OPS.transform && args?.length === 6) {
          currentTransform = multiplyMatrices(currentTransform, args.map(Number) as Matrix);
          continue;
        }
        if (
          operation === pdfjs.OPS.paintImageXObject ||
          operation === pdfjs.OPS.paintInlineImageXObject ||
          operation === pdfjs.OPS.paintImageMaskXObject
        ) {
          imageCount += 1;
        }
        if (operation !== pdfjs.OPS.constructPath) continue;
        collectPathLines(args?.[1], viewport, currentTransform, lines, pathBoxes);
        const bounds = getPdfBounds(args?.[2]);
        if (!bounds) continue;
        let [x0, y0, x1, y1] = bounds;
        // Hairline rules have a zero-width or zero-height path bound. Give them
        // a half-point visible box so they remain available to the mapper.
        const minStrokeExtentPt = 0.5;
        if (x1 - x0 < minStrokeExtentPt) {
          const mid = (x0 + x1) / 2;
          x0 = mid - minStrokeExtentPt / 2;
          x1 = mid + minStrokeExtentPt / 2;
        }
        if (y1 - y0 < minStrokeExtentPt) {
          const mid = (y0 + y1) / 2;
          y0 = mid - minStrokeExtentPt / 2;
          y1 = mid + minStrokeExtentPt / 2;
        }
        const corners: Point[] = [
          [x0, y0], [x0, y1], [x1, y0], [x1, y1],
        ].map(([x, y]) => {
          const point = transformPoint(currentTransform, x!, y!);
          return viewport.convertToViewportPoint(point[0], point[1]) as Point;
        });
        const box = boxFromPoints(corners, viewport.width, viewport.height);
        if (!box) continue;
        const pathOps = args?.[1];
        const pathCommands = pathOps && typeof pathOps === "object" ? Object.keys(pathOps).length : 0;
        const pathKind = Number(args?.[0]);
        const kind = pathKind === 23 ? "fill" : pathKind === 24 || pathKind === 25 || pathKind === 26 || pathKind === 27 ? "fill-stroke" : "stroke";
        shapes.push({ kind, box, pathCommands });
      }

      pages.push({
        page: pageNumber,
        widthPt: viewport.width,
        heightPt: viewport.height,
        text,
        shapes,
        lines,
        pathBoxes,
        annotations,
        imageCount,
      });
      page.cleanup();
    }
  } finally {
    await document.destroy();
  }

  return {
    pages,
    stats: {
      pageCount: pages.length,
      textItems: pages.reduce((total, page) => total + page.text.length, 0),
      shapes: pages.reduce((total, page) => total + page.shapes.length, 0),
      images: pages.reduce((total, page) => total + page.imageCount, 0),
    },
  };
}
