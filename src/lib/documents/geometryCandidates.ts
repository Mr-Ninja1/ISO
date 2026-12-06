import type { NormalizedBox } from "@/types/documentForms";
import type { PdfPageGeometry } from "@/lib/documents/pdfGeometry";

export type GeometryCandidate = {
  id: string;
  kind: "cell" | "checkbox";
  box: NormalizedBox;
  nearbyText: string[];
};

export type GeometryGridCandidate = {
  id: string;
  page: number;
  box: NormalizedBox;
  rows: number;
  columns: Array<{ x: [number, number]; headerText: string }>;
  headerBottom: number;
};

type Segment = { start: number; end: number; center: number };

function groupSegments(segments: Segment[], tolerance = 0.0025) {
  const sorted = [...segments].sort((a, b) => a.center - b.center);
  const groups: Array<{ center: number; spans: Array<[number, number]> }> = [];
  for (const segment of sorted) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.center - segment.center) <= tolerance) {
      last.center = (last.center * last.spans.length + segment.center) / (last.spans.length + 1);
      last.spans.push([segment.start, segment.end]);
    } else {
      groups.push({ center: segment.center, spans: [[segment.start, segment.end]] });
    }
  }
  return groups;
}

function spansCover(spans: Array<[number, number]>, from: number, to: number, tolerance = 0.004) {
  const intervals = spans
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as [number, number])
    .filter(([a, b]) => b >= from - tolerance && a <= to + tolerance)
    .sort((a, b) => a[0] - b[0]);
  let coveredTo = from;
  for (const [start, end] of intervals) {
    if (start > coveredTo + tolerance) return false;
    coveredTo = Math.max(coveredTo, end);
    if (coveredTo >= to - tolerance) return true;
  }
  return false;
}

function nearbyLabels(page: PdfPageGeometry, box: NormalizedBox) {
  const [x0, y0, x1] = box;
  const relevant = page.text
    .map((item) => ({ item, cx: (item.box[0] + item.box[2]) / 2, cy: (item.box[1] + item.box[3]) / 2 }))
    .filter(({ item, cx, cy }) => {
      const horizontallyRelated = item.box[2] >= x0 - 0.05 && item.box[0] <= x1 + 0.05;
      const verticallyRelated = (cy >= y0 - 0.055 && cy <= y0 + 0.018) || (cy >= y0 && cy <= box[3]);
      return horizontallyRelated && verticallyRelated && cx >= x0 - 0.06;
    })
    .sort((a, b) => Math.abs(a.cy - y0) - Math.abs(b.cy - y0) || a.item.box[0] - b.item.box[0]);
  return relevant.slice(0, 5).map(({ item }) => item.text);
}

function extractGridLines(page: PdfPageGeometry) {
  const horizontal: Segment[] = [];
  const vertical: Segment[] = [];
  for (const line of page.lines) {
    const [x0, y0] = line.start;
    const [x1, y1] = line.end;
    if (Math.abs(y1 - y0) <= 0.003 && Math.abs(x1 - x0) > 0.025) horizontal.push({ start: Math.min(x0, x1), end: Math.max(x0, x1), center: (y0 + y1) / 2 });
    else if (Math.abs(x1 - x0) <= 0.003 && Math.abs(y1 - y0) > 0.015) vertical.push({ start: Math.min(y0, y1), end: Math.max(y0, y1), center: (x0 + x1) / 2 });
  }
  for (const shape of page.shapes) {
    const [x0, y0, x1, y1] = shape.box;
    const width = x1 - x0;
    const height = y1 - y0;
    if (width >= height * 5 && width > 0.025) horizontal.push({ start: x0, end: x1, center: (y0 + y1) / 2 });
    else if (height >= width * 5 && height > 0.015) vertical.push({ start: y0, end: y1, center: (x0 + x1) / 2 });
    else if (width >= 0.025 && height >= 0.018) {
      horizontal.push({ start: x0, end: x1, center: y0 }, { start: x0, end: x1, center: y1 });
      vertical.push({ start: y0, end: y1, center: x0 }, { start: y0, end: y1, center: x1 });
    }
  }
  return { horizontal: groupSegments(horizontal), vertical: groupSegments(vertical) };
}

function lineSpansCover(spans: Array<[number, number]>, from: number, to: number, tolerance = 0.004) {
  const intervals = spans.map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as [number, number])
    .filter(([a, b]) => b >= from - tolerance && a <= to + tolerance)
    .sort((a, b) => a[0] - b[0]);
  let coveredTo = from;
  for (const [start, end] of intervals) {
    if (start > coveredTo + tolerance) return false;
    coveredTo = Math.max(coveredTo, end);
    if (coveredTo >= to - tolerance) return true;
  }
  return false;
}

/** Find complete table grids once; cells are expanded in the renderer from rows × columns. */
export function buildGeometryGridCandidates(page: PdfPageGeometry): GeometryGridCandidate[] {
  const { horizontal, vertical } = extractGridLines(page);
  const regions: Array<{ x0: number; x1: number; top: number; bottom: number; levels: number[]; columns: number[] }> = [];
  for (let leftIndex = 0; leftIndex < vertical.length - 1; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < vertical.length; rightIndex += 1) {
      const left = vertical[leftIndex]!;
      const right = vertical[rightIndex]!;
      const width = right.center - left.center;
      if (width < 0.08) continue;
      const top = Math.max(Math.min(...left.spans.map(([a]) => a)), Math.min(...right.spans.map(([a]) => a)));
      const bottom = Math.min(Math.max(...left.spans.map(([, b]) => b)), Math.max(...right.spans.map(([, b]) => b)));
      if (bottom - top < 0.09) continue;
      const levels = horizontal.filter((line) => line.center >= top && line.center <= bottom && lineSpansCover(line.spans, left.center, right.center)).map((line) => line.center);
      if (levels.length < 4) continue;
      const rowHeights = levels.slice(1).map((value, index) => value - levels[index]!);
      const typicalRow = rowHeights.sort((a, b) => a - b)[Math.floor(rowHeights.length / 2)] || 0;
      if (typicalRow < 0.008 || typicalRow > 0.12) continue;
      const boundaryIndexes = vertical.flatMap((line, index) => lineSpansCover(line.spans, levels[1]!, bottom, 0.008) && line.center >= left.center && line.center <= right.center ? [index] : []);
      const columns = [leftIndex, ...boundaryIndexes.filter((index) => index > leftIndex && index < rightIndex), rightIndex]
        .filter((value, index, array) => index === 0 || vertical[value]!.center - vertical[array[index - 1]!]!.center > 0.008)
        .map((index) => vertical[index]!.center);
      if (columns.length < 3) continue;
      regions.push({ x0: left.center, x1: right.center, top: levels[0]!, bottom: levels[levels.length - 1]!, levels, columns });
    }
  }

  const unique: typeof regions = [];
  for (const region of regions.sort((a, b) => (b.x1 - b.x0) * (b.bottom - b.top) - (a.x1 - a.x0) * (a.bottom - a.top))) {
    const nested = unique.some((existing) => region.x0 >= existing.x0 - 0.008 && region.x1 <= existing.x1 + 0.008 && region.top >= existing.top - 0.015 && region.bottom <= existing.bottom + 0.015);
    if (!nested) unique.push(region);
  }

  const grids = unique.flatMap((region, regionIndex) => {
    let headerRowCount = 0;
    for (let rowIndex = 0; rowIndex < region.levels.length - 1; rowIndex += 1) {
      const rowTop = region.levels[rowIndex]!;
      const rowBottom = region.levels[rowIndex + 1]!;
      const headerTextCount = page.text.filter((item) => {
        const centerX = (item.box[0] + item.box[2]) / 2;
        const centerY = (item.box[1] + item.box[3]) / 2;
        return centerX >= region.x0 && centerX <= region.x1 && centerY >= rowTop && centerY <= rowBottom;
      }).length;
      if (rowIndex === 0 && headerTextCount === 0) break;
      if (headerTextCount >= Math.max(2, Math.ceil((region.columns.length - 1) * 0.5))) headerRowCount = rowIndex + 1;
      else break;
    }
    if (headerRowCount === 0) headerRowCount = 1;
    const headerBottom = region.levels[Math.min(headerRowCount, region.levels.length - 1)]!;
    const bodyLevels = region.levels.filter((level) => level >= headerBottom - 0.002);
    const rows = Math.max(1, bodyLevels.length - 1);
    const box: NormalizedBox = [region.x0, headerBottom, region.x1, region.bottom];
    const columns = region.columns.slice(0, -1).map((x0, index) => {
      const x1 = region.columns[index + 1]!;
      const headerText = page.text.filter((item) => {
        const centerX = (item.box[0] + item.box[2]) / 2;
        const centerY = (item.box[1] + item.box[3]) / 2;
        return centerX >= x0 && centerX <= x1 && centerY >= region.top && centerY <= headerBottom;
      }).sort((a, b) => a.box[1] - b.box[1]).map((item) => item.text).join(" ").trim();
      return { x: [x0, x1] as [number, number], headerText };
    });
    if (columns.length < 2 || rows < 1 || box[3] <= box[1]) return [];
    return [{ id: `grid_${regionIndex + 1}`, page: page.page, box, rows, columns, headerBottom }];
  });
  const deduplicated = grids.filter((grid, index) => !grids.slice(0, index).some((prior) => {
    const sameX = Math.abs(prior.box[0] - grid.box[0]) < 0.02 && Math.abs(prior.box[2] - grid.box[2]) < 0.02;
    const overlapY = Math.min(prior.box[3], grid.box[3]) - Math.max(prior.box[1], grid.box[1]);
    return sameX && overlapY / Math.max(0.001, Math.min(prior.box[3] - prior.box[1], grid.box[3] - grid.box[1])) > 0.7;
  }));
  if (deduplicated.length) {
    const expanded = deduplicated.map((grid, index) => {
      const nearbyRows: Array<{ items: PdfPageGeometry["text"]; centerY: number }> = [];
      for (const item of page.text) {
        const centerY = (item.box[1] + item.box[3]) / 2;
        if (centerY < grid.box[1] - 0.12 || centerY > grid.box[1] + 0.02) continue;
        const row = nearbyRows.find((candidate) => Math.abs(candidate.centerY - centerY) <= 0.014);
        if (row) row.items.push(item);
        else nearbyRows.push({ items: [item], centerY });
      }
      const header = nearbyRows
        .map((row) => {
          const headerMargin = Math.min(0.16, (grid.box[2] - grid.box[0]) * 0.3);
          return { ...row, items: row.items.filter((item) => {
            const centerX = (item.box[0] + item.box[2]) / 2;
            return centerX >= grid.box[0] - headerMargin && centerX <= grid.box[2] + headerMargin;
          }) };
        })
        .filter((row) => row.items.length > grid.columns.length)
        .sort((a, b) => Math.abs(a.centerY - grid.box[1]) - Math.abs(b.centerY - grid.box[1]) || b.items.length - a.items.length)[0];
      if (!header) return { ...grid, id: `grid_${index + 1}` };

      const headerItems = [...header.items].sort((a, b) => a.box[0] - b.box[0]);
      const centers = headerItems.map((item) => (item.box[0] + item.box[2]) / 2);
      const boundaries = centers.slice(1).map((center, centerIndex) => (centers[centerIndex]! + center) / 2);
      let columns = grid.columns;
      const newColumns: GeometryGridCandidate["columns"] = [];
      if (centers[0]! < grid.box[0] - 0.008) {
        const right = boundaries[0]!;
        newColumns.push({ x: [Math.max(0, centers[0]! - (right - centers[0]!)), right], headerText: headerItems[0]!.text });
      }
      newColumns.push(...columns.map((column) => {
        const matching = headerItems.filter((item) => {
          const center = (item.box[0] + item.box[2]) / 2;
          return center >= column.x[0] - 0.01 && center <= column.x[1] + 0.01;
        });
        return { ...column, headerText: matching.map((item) => item.text).join(" ") || column.headerText };
      }));
      if (centers[centers.length - 1]! > grid.box[2] + 0.008) {
        const left = boundaries[boundaries.length - 1]!;
        const lastCenter = centers[centers.length - 1]!;
        newColumns.push({ x: [left, Math.min(1, lastCenter + (lastCenter - left))], headerText: headerItems[headerItems.length - 1]!.text });
      }
      if (newColumns.length > columns.length && headerItems.length === newColumns.length) columns = newColumns;

      const textBottom = Math.max(...headerItems.map((item) => item.box[3]));
      const bodyTop = horizontal.map((line) => line.center)
        .filter((line) => line >= textBottom - 0.002 && line <= grid.box[1] + 0.03)
        .sort((a, b) => Math.abs(a - textBottom) - Math.abs(b - textBottom))[0] ?? grid.box[1];
      const levels = horizontal.filter((line) => line.center >= bodyTop - 0.002 && line.center <= grid.box[3] + 0.002 && lineSpansCover(line.spans, grid.box[0], grid.box[2], 0.008)).map((line) => line.center);
      return {
        ...grid,
        id: `grid_${index + 1}`,
        box: [Math.min(grid.box[0], columns[0]!.x[0]), bodyTop, Math.max(grid.box[2], columns[columns.length - 1]!.x[1]), grid.box[3]] as NormalizedBox,
        rows: Math.max(1, levels.length - 1),
        headerBottom: bodyTop,
        columns,
      };
    });
    const merged: GeometryGridCandidate[] = [];
    for (const grid of expanded) {
      const duplicateIndex = merged.findIndex((prior) => {
        if (prior.rows !== grid.rows || prior.columns.length !== grid.columns.length) return false;
        const priorLabels = prior.columns.map((column) => column.headerText.toLowerCase().replace(/[^a-z0-9]/g, ""));
        const nextLabels = grid.columns.map((column) => column.headerText.toLowerCase().replace(/[^a-z0-9]/g, ""));
        if (priorLabels.some((label, labelIndex) => label && nextLabels[labelIndex] && label !== nextLabels[labelIndex])) return false;
        const overlapX = Math.min(prior.box[2], grid.box[2]) - Math.max(prior.box[0], grid.box[0]);
        const overlapY = Math.min(prior.box[3], grid.box[3]) - Math.max(prior.box[1], grid.box[1]);
        return overlapX / Math.max(0.001, Math.min(prior.box[2] - prior.box[0], grid.box[2] - grid.box[0])) > 0.7 &&
          overlapY / Math.max(0.001, Math.min(prior.box[3] - prior.box[1], grid.box[3] - grid.box[1])) > 0.7;
      });
      if (duplicateIndex < 0) {
        merged.push(grid);
        continue;
      }
      const prior = merged[duplicateIndex]!;
      const source = grid.box[2] - grid.box[0] > prior.box[2] - prior.box[0] ? grid : prior;
      merged[duplicateIndex] = {
        ...source,
        box: [Math.min(prior.box[0], grid.box[0]), Math.min(prior.box[1], grid.box[1]), Math.max(prior.box[2], grid.box[2]), Math.max(prior.box[3], grid.box[3])],
        headerBottom: Math.min(prior.headerBottom, grid.headerBottom),
        columns: source.columns.map((column, columnIndex) => ({
          ...column,
          x: [columnIndex === 0 ? Math.min(prior.box[0], grid.box[0]) : column.x[0], columnIndex === source.columns.length - 1 ? Math.max(prior.box[2], grid.box[2]) : column.x[1]],
        })),
      };
    }
    const cleaned = merged.filter((grid, index) => !merged.some((parent, parentIndex) => {
      if (parentIndex === index || parent.columns.length <= grid.columns.length) return false;
      const containedX = grid.box[0] >= parent.box[0] - 0.01 && grid.box[2] <= parent.box[2] + 0.01;
      const sharedY = Math.min(grid.box[3], parent.box[3]) - Math.max(grid.box[1], parent.box[1]);
      const overlap = sharedY / Math.max(0.001, Math.min(grid.box[3] - grid.box[1], parent.box[3] - parent.box[1]));
      return containedX && overlap > 0.8;
    }));
    return cleaned.map((grid, index) => ({ ...grid, id: `grid_${index + 1}` }));
  }

  // Some PDFs draw table row rules as thin strokes but omit detectable vertical
  // rules. In that case, use the column headings to recover column positions.
  const textRows: Array<{ items: PdfPageGeometry["text"]; centerY: number }> = [];
  for (const item of [...page.text].sort((a, b) => a.box[1] - b.box[1])) {
    const centerY = (item.box[1] + item.box[3]) / 2;
    const row = textRows.find((candidate) => Math.abs(candidate.centerY - centerY) <= 0.012);
    if (row) row.items.push(item);
    else textRows.push({ items: [item], centerY });
  }
  const fallback: GeometryGridCandidate[] = [];
  for (const header of textRows.filter((row) => row.items.length >= 3)) {
    const headerBottomText = Math.max(...header.items.map((item) => item.box[3]));
    const headTextX = header.items.map((item) => (item.box[0] + item.box[2]) / 2).sort((a, b) => a - b);
    const marker = horizontal.find((line) => line.center >= headerBottomText - 0.002 && line.center <= headerBottomText + 0.025 && lineSpansCover(line.spans, headTextX[0]!, headTextX[headTextX.length - 1]!));
    if (!marker) continue;
    const headerSpan = marker.spans.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0]!;
    const x0 = headerSpan[0];
    const x1 = headerSpan[1];
    const columnHeaders = [...header.items].sort((a, b) => a.box[0] - b.box[0]);
    if (columnHeaders.length < 3) continue;
    const columnCenters = columnHeaders.map((item) => (item.box[0] + item.box[2]) / 2);
    const levels = horizontal.filter((line) => line.center >= marker.center && lineSpansCover(line.spans, x0, x1, 0.008)).map((line) => line.center);
    if (levels.length < 4) continue;
    // Fallback grids are only justified by a repeated set of row rules. A
    // nearby sequence of form sections and comment boxes can also produce
    // horizontal rules, but those must not be stretched into one giant table.
    const rowHeights = levels.slice(1).map((level, index) => level - levels[index]!);
    const typical = [...rowHeights.slice(0, 3)].sort((a, b) => a - b)[1] || 0;
    if (typical < 0.008 || typical > 0.12) continue;
    let lastRegularLevelIndex = 0;
    for (let gapIndex = 0; gapIndex < rowHeights.length; gapIndex += 1) {
      if (rowHeights[gapIndex]! < typical * 0.72 || rowHeights[gapIndex]! > typical * 1.2) break;
      lastRegularLevelIndex = gapIndex + 1;
    }
    if (lastRegularLevelIndex < 3) continue;
    const tableLevels = levels.slice(0, lastRegularLevelIndex + 1);
    const typicalGap = [...columnCenters.slice(1).map((center, index) => center - columnCenters[index]!)].sort((a, b) => a - b)[Math.floor((columnCenters.length - 1) / 2)] || 0;
    const hasPromptColumn = columnCenters.length >= 3 && columnCenters[0]! - x0 > typicalGap * 1.15;
    // A question label followed by four or more evenly spaced answer headings
    // is a checkbox/rating matrix, not a set of fillable table cells. Leave its
    // measured checkbox candidates available so each printed control is mapped
    // individually instead of covering labels with full-cell inputs.
    if (hasPromptColumn && columnCenters.length >= 4) continue;
    const lastCenter = columnCenters[columnCenters.length - 1]!;
    const previousCenter = columnCenters[columnCenters.length - 2]!;
    const inferredRight = lastCenter + (lastCenter - previousCenter) / 2;
    const rightEdge = x1 < lastCenter || x1 - inferredRight > typicalGap * 1.5 ? inferredRight : x1;
    const categoryEdges = columnCenters.slice(1).map((center, index) => (columnCenters[index]! + center) / 2);
    const promptBoundary = hasPromptColumn ? Math.max(x0 + 0.01, columnCenters[0]! - typicalGap / 2) : x0;
    const columns = [x0, ...(hasPromptColumn ? [promptBoundary] : []), ...categoryEdges, rightEdge];
    if (columns.length !== columnHeaders.length + (hasPromptColumn ? 2 : 1) || columns.some((edge, index) => index > 0 && edge <= columns[index - 1]!)) continue;
    const headerBottom = marker.center;
    const bodyLevels = tableLevels.filter((level) => level >= headerBottom - 0.002);
    const rows = Math.max(1, bodyLevels.length - 1);
    const gridBox: NormalizedBox = [x0, headerBottom, Math.max(x1, rightEdge), bodyLevels[bodyLevels.length - 1]!];
    fallback.push({
      id: `grid_${fallback.length + 1}`,
      page: page.page,
      box: gridBox,
      rows,
      headerBottom,
      columns: [
        ...(hasPromptColumn ? [{ x: [columns[0]!, columns[1]!] as [number, number], headerText: "" }] : []),
        ...columnHeaders.map((item, index) => ({
          x: [columns[index + (hasPromptColumn ? 1 : 0)]!, columns[index + (hasPromptColumn ? 2 : 1)]!] as [number, number],
          headerText: item.text,
        })),
      ],
    });
  }
  const uniqueFallback = fallback.filter((grid, index) => !fallback.slice(0, index).some((prior) => Math.abs(prior.box[0] - grid.box[0]) < 0.02 && Math.abs(prior.box[2] - grid.box[2]) < 0.02 && Math.abs(prior.box[1] - grid.box[1]) < 0.03));
  return uniqueFallback.filter((grid) => !uniqueFallback.some((parent) => {
    if (parent === grid || parent.columns.length <= grid.columns.length || grid.rows < parent.rows) return false;
    const sharedLeft = Math.abs(grid.box[0] - parent.box[0]) <= 0.02;
    const narrower = grid.box[2] < parent.box[2] - 0.02;
    const extendsAbove = grid.box[1] < parent.box[1] - 0.025;
    const sharedBottom = Math.abs(grid.box[3] - parent.box[3]) <= 0.03;
    return sharedLeft && narrower && extendsAbove && sharedBottom;
  }));
}

export function findInlineCheckboxMarkers(textItems: PdfPageGeometry["text"]): NormalizedBox[] {
  const markers: NormalizedBox[] = [];
  const markerPattern = /\[\s*\]|\(\s*\)|☐|□/g;
  for (const item of textItems) {
    const text = item.text;
    const textWidth = item.box[2] - item.box[0];
    const textHeight = item.box[3] - item.box[1];
    if (!text || textWidth <= 0 || textHeight <= 0) continue;
    const charWidth = textWidth / text.length;
    for (const match of text.matchAll(markerPattern)) {
      const index = match.index;
      const glyphWidth = match[0].length * charWidth;
      const markerWidth = Math.max(glyphWidth, textHeight * 0.9);
      const centerX = item.box[0] + (index + match[0].length / 2) * charWidth;
      const centerY = (item.box[1] + item.box[3]) / 2;
      const markerHeight = Math.min(textHeight, markerWidth);
      const x0 = Math.max(0, centerX - markerWidth / 2);
      const y0 = Math.max(0, centerY - markerHeight / 2);
      markers.push([x0, y0, Math.min(1, centerX + markerWidth / 2), Math.min(1, centerY + markerHeight / 2)]);
    }
  }
  // Some generated PDFs split `[` and `]` into separate text objects. Pair those
  // fragments on the same baseline so their marker geometry remains available.
  const detachedLeftMarkers = textItems.filter((item) => /^[\[(]\s*$/.test(item.text.trim()));
  for (const leftMarker of detachedLeftMarkers) {
    const leftRight = leftMarker.box[2];
    const pairedRight = textItems.find((item) => {
      const text = item.text.trim();
      const sameLine = Math.abs((item.box[1] + item.box[3] - leftMarker.box[1] - leftMarker.box[3]) / 2) <= 0.012;
      return sameLine && item.box[0] >= leftRight - 0.002 && item.box[0] - leftRight <= 0.025 && /^[\])]/.test(text);
    });
    if (!pairedRight) continue;
    const size = Math.max(leftMarker.box[3] - leftMarker.box[1], pairedRight.box[3] - pairedRight.box[1]);
    const centerX = (leftMarker.box[0] + leftRight) / 2;
    const centerY = (leftMarker.box[1] + leftMarker.box[3]) / 2;
    const existing = markers.some((box) => Math.abs((box[0] + box[2]) / 2 - centerX) <= size && Math.abs((box[1] + box[3]) / 2 - centerY) <= size);
    if (!existing) markers.push([leftMarker.box[0], centerY - size / 2, leftRight, centerY + size / 2]);
  }
  return markers;
}

/** Build candidate fill boxes only where measured vector lines enclose a cell. */
export function buildGeometryCandidates(page: PdfPageGeometry): GeometryCandidate[] {
  const horizontal: Segment[] = [];
  const vertical: Segment[] = [];
  const smallShapes: NormalizedBox[] = [];

  for (const line of page.lines) {
    const [x0, y0] = line.start;
    const [x1, y1] = line.end;
    if (Math.abs(y1 - y0) <= 0.003 && Math.abs(x1 - x0) > 0.025) {
      horizontal.push({ start: Math.min(x0, x1), end: Math.max(x0, x1), center: (y0 + y1) / 2 });
    } else if (Math.abs(x1 - x0) <= 0.003 && Math.abs(y1 - y0) > 0.015) {
      vertical.push({ start: Math.min(y0, y1), end: Math.max(y0, y1), center: (x0 + x1) / 2 });
    }
  }

  for (const shape of page.shapes) {
    const [x0, y0, x1, y1] = shape.box;
    const width = x1 - x0;
    const height = y1 - y0;
    if (width >= height * 5 && width > 0.025) horizontal.push({ start: x0, end: x1, center: (y0 + y1) / 2 });
    else if (height >= width * 5 && height > 0.015) vertical.push({ start: y0, end: y1, center: (x0 + x1) / 2 });
    else if (width >= 0.004 && height >= 0.004 && width <= 0.04 && height <= 0.04) smallShapes.push(shape.box);
  }

  const horizontalLines = groupSegments(horizontal);
  const verticalLines = groupSegments(vertical);
  const candidates: GeometryCandidate[] = [];
  const seen = new Set<string>();
  const add = (kind: GeometryCandidate["kind"], box: NormalizedBox) => {
    const key = box.map((value) => Math.round(value * 10_000)).join(":");
    if (seen.has(key) || candidates.length >= 600) return;
    seen.add(key);
    candidates.push({ id: `candidate_${candidates.length + 1}`, kind, box, nearbyText: nearbyLabels(page, box) });
  };

  for (const annotation of page.annotations) add(annotation.kind, annotation.box);
  for (const box of [...page.pathBoxes].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const width = box[2] - box[0];
    const height = box[3] - box[1];
    add(width <= 0.04 && height <= 0.04 ? "checkbox" : "cell", box);
  }

  for (let yi = 0; yi < horizontalLines.length - 1; yi += 1) {
    const top = horizontalLines[yi]!;
    const bottom = horizontalLines[yi + 1]!;
    const rowHeight = bottom.center - top.center;
    if (rowHeight < 0.008 || rowHeight > 0.12) continue;
    const rowVerticalLines = verticalLines.filter((line) => spansCover(line.spans, top.center, bottom.center));
    for (let xi = 0; xi < rowVerticalLines.length - 1; xi += 1) {
      const left = rowVerticalLines[xi]!;
      const right = rowVerticalLines[xi + 1]!;
      const columnWidth = right.center - left.center;
      if (columnWidth < 0.025 || columnWidth > 0.9) continue;
      if (!spansCover(top.spans, left.center, right.center) || !spansCover(bottom.spans, left.center, right.center)) continue;
      const insetX = Math.min(0.002, columnWidth * 0.04);
      const insetY = Math.min(0.002, rowHeight * 0.04);
      add("cell", [left.center + insetX, top.center + insetY, right.center - insetX, bottom.center - insetY]);
    }
  }

  for (const box of smallShapes) add("checkbox", box);
  for (const box of findInlineCheckboxMarkers(page.text)) add("checkbox", box);

  for (const text of page.text.filter((item) => /^date\s*:?$/i.test(item.text.trim()))) {
    const parent = candidates
      .filter(({ box }) => box[0] <= text.box[0] && box[1] <= text.box[1] && box[2] >= text.box[2] && box[3] >= text.box[3])
      .filter(({ box }) => box[2] - box[0] > 0.12 && box[3] - box[1] > 0.03)
      .sort((a, b) => (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]) - (b.box[2] - b.box[0]) * (b.box[3] - b.box[1]))[0];
    if (!parent) continue;
    const box: NormalizedBox = [text.box[2] + 0.006, text.box[1] - 0.004, parent.box[2] - 0.006, text.box[3] + 0.004];
    if (box[2] - box[0] >= 0.04 && box[3] > box[1]) add("cell", box);
  }

  return candidates;
}
