import { inferColumnTypes, parseCellValue } from "./value-parser";
import { validateExtractedTable } from "./quality-validator";
import type {
  ExtractionMethod,
  ExtractedTable,
  HorizontalSegment,
  PageVectorGeometry,
  PdfToken,
  TableMergeRange,
  VectorGridRegion,
} from "./types";

interface VisualRow {
  y0: number;
  y1: number;
  yCenter: number;
  fontSize: number;
  isBold: boolean;
  tokens: PdfToken[];
}

const STANDALONE_CURRENCY_RE = /^(US\$|U\$S|USD|ARS|EUR|\$|€|£)$/i;
const PAGE_FOOTER_RE =
  /^(p[aá]gina|page|p[aá]g\.?)\s*\d+(\s*(de|of|\/)\s*\d+)?$/i;

function median(values: number[], fallback = 10): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function joinTokensInOrder(tokens: PdfToken[]): string {
  if (tokens.length === 0) return "";
  const medFont = median(tokens.map((t) => t.fontSize), 10);
  const sorted = [...tokens].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > Math.max(3, medFont * 0.55)) return ya - yb;
    return a.x0 - b.x0;
  });

  let out = "";
  let prev: PdfToken | null = null;
  for (const tok of sorted) {
    const clean = tok.text.trim();
    if (!clean) continue;
    if (!prev) {
      out = clean;
    } else {
      const sameLine = Math.abs((prev.y0 + prev.y1) / 2 - (tok.y0 + tok.y1) / 2) <= Math.max(4, medFont * 0.6);
      if (!sameLine) {
        out =
          out.endsWith("-") && !out.endsWith(" -")
            ? `${out}${clean}`
            : `${out} ${clean}`;
      } else {
        const gap = tok.x0 - prev.x1;
        const avgChar = Math.max(3, tok.fontSize * 0.45);
        // Keep hyphenated part codes/section numbers intact (e.g. "10-" + "1" -> "10-1")
        if (out.endsWith("-") && /^\d+[A-Za-z]?$/.test(clean)) {
          out = `${out}${clean}`;
        } else {
          out += gap >= avgChar * 0.25 ? ` ${clean}` : clean;
        }
      }
    }
    prev = tok;
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * Extracts a table from a detected PDF vector grid region (horizontal & vertical rules),
 * preserving exact cell boundaries and detecting real colSpan / rowSpan merges where
 * interior borders are absent.
 */
function extractTableFromVectorGrid(
  region: VectorGridRegion,
  tokens: PdfToken[],
  pageNumber: number,
  methodOverride?: ExtractionMethod,
  hybridDuplicatesFiltered = 0
): { table: ExtractedTable; usedTokens: Set<PdfToken> } | null {
  const numCols = region.colBounds.length - 1;
  const numRows = region.rowBounds.length - 1;
  if (numCols < 2 || numRows < 2) return null;

  const pad = 4;
  const usedTokens = new Set<PdfToken>();
  const cellTokens: PdfToken[][][] = Array.from({ length: numRows }, () =>
    Array.from({ length: numCols }, () => [])
  );

  for (const tok of tokens) {
    const cx = (tok.x0 + tok.x1) / 2;
    const cy = (tok.y0 + tok.y1) / 2;
    if (
      cx < region.x0 - pad ||
      cx > region.x1 + pad ||
      cy < region.y0 - pad ||
      cy > region.y1 + pad
    ) {
      continue;
    }

    let colIdx = -1;
    for (let c = 0; c < numCols; c++) {
      if (cx >= region.colBounds[c] - pad && cx <= region.colBounds[c + 1] + pad) {
        colIdx = c;
        break;
      }
    }

    let rowIdx = -1;
    for (let r = 0; r < numRows; r++) {
      if (cy >= region.rowBounds[r] - pad && cy <= region.rowBounds[r + 1] + pad) {
        rowIdx = r;
        break;
      }
    }

    if (rowIdx >= 0 && colIdx >= 0) {
      cellTokens[rowIdx][colIdx].push(tok);
      usedTokens.add(tok);
    }
  }

  if (usedTokens.size < 3) return null;

  // Detect interior missing vertical borders (colSpan merges).
  // For headerGuided tables (where vertical rules only frame the header band),
  // keep every data row locked to the header's column boundaries.
  const hasVerticalDivider = (colBoundaryIdx: number, rowIdx: number): boolean => {
    if (region.headerGuided && rowIdx > 0) return true;
    const x = region.colBounds[colBoundaryIdx];
    const ry0 = region.rowBounds[rowIdx];
    const ry1 = region.rowBounds[rowIdx + 1];
    const rowMid = (ry0 + ry1) / 2;
    return region.vSegments.some(
      (v) => Math.abs(v.x - x) <= 5 && v.y0 <= rowMid + 2 && v.y1 >= rowMid - 2
    );
  };

  const merges: TableMergeRange[] = [];
  const rawGrid: string[][] = Array.from({ length: numRows }, () =>
    Array<string>(numCols).fill("")
  );

  for (let r = 0; r < numRows; r++) {
    let c = 0;
    while (c < numCols) {
      let endC = c;
      while (endC + 1 < numCols && !hasVerticalDivider(endC + 1, r)) {
        endC++;
      }
      if (endC > c) {
        const mergedTokens: PdfToken[] = [];
        for (let k = c; k <= endC; k++) mergedTokens.push(...cellTokens[r][k]);
        const text = joinTokensInOrder(mergedTokens);
        rawGrid[r][c] = text;
        if (text.length > 0) {
          merges.push({ startRow: r, startCol: c, endRow: r, endCol: endC });
        }
      } else {
        rawGrid[r][c] = joinTokensInOrder(cellTokens[r][c]);
      }
      c = endC + 1;
    }
  }

  // Drop completely empty rows while remapping merge indices cleanly
  const rowIndexMap = new Map<number, number>();
  const nonEmptyRows: string[][] = [];
  for (let r = 0; r < rawGrid.length; r++) {
    if (rawGrid[r].some((v) => v.trim().length > 0)) {
      rowIndexMap.set(r, nonEmptyRows.length);
      nonEmptyRows.push(rawGrid[r]);
    }
  }

  if (nonEmptyRows.length === 0) return null;

  const remappedMerges: TableMergeRange[] = [];
  for (const m of merges) {
    const nr = rowIndexMap.get(m.startRow);
    if (nr !== undefined) {
      remappedMerges.push({
        startRow: nr,
        endRow: nr,
        startCol: m.startCol,
        endCol: m.endCol,
      });
    }
  }

  const cleaned = cleanupTableGrid(nonEmptyRows, remappedMerges);
  const firstRowBold = isRowMostlyBold(cellTokens[0]?.flat() ?? []);
  const hasDetectedHeader = detectHeaderRow(cleaned.rows, firstRowBold, true);
  const columnTypes = inferColumnTypes(cleaned.rows, hasDetectedHeader);
  const ocrConfidences = Array.from(usedTokens)
    .map((t) => t.confidence)
    .filter((c): c is number => typeof c === "number");
  const resolvedMethod: ExtractionMethod = methodOverride ?? "vector-grid";

  const quality = validateExtractedTable({
    rows: cleaned.rows,
    hasDetectedHeader,
    columnTypes,
    method: resolvedMethod,
    raggedRowCount: 0,
    ocrWordConfidences: ocrConfidences,
    hybridDuplicatesFiltered,
  });

  return {
    usedTokens,
    table: {
      id: `p${pageNumber}-vg-${Math.round(region.y0)}`,
      name: `Tabla (Pág. ${pageNumber})`,
      pages: [pageNumber],
      method: resolvedMethod,
      hasDetectedHeader,
      rows: cleaned.rows,
      merges: cleaned.merges,
      columnTypes,
      quality,
      rawDiagnostics: {
        raggedRowCount: 0,
        ocrWordConfidences: ocrConfidences,
        columnBounds: region.colBounds,
        hybridDuplicatesFiltered,
      },
    },
  };
}

function isRowMostlyBold(tokens: PdfToken[]): boolean {
  if (tokens.length === 0) return false;
  const totalChars = tokens.reduce((acc, t) => acc + t.text.trim().length, 0);
  if (totalChars === 0) return false;
  const boldChars = tokens
    .filter((t) => t.isBold)
    .reduce((acc, t) => acc + t.text.trim().length, 0);
  return boldChars / totalChars >= 0.6;
}

function detectHeaderRow(
  rows: string[][],
  firstRowBold: boolean,
  hadRuleUnderHeader: boolean
): boolean {
  if (rows.length < 2) return false;
  const row0 = rows[0];
  const colCount = row0.length;
  if (colCount === 0) return false;

  const nonEmpty0 = row0.filter((c) => c.trim().length > 0);
  if (nonEmpty0.length === 0) return false;

  // Count how many cells in row 0 are pure numbers/currencies/dates
  const typedInRow0 = nonEmpty0.filter((c) => {
    const t = parseCellValue(c).type;
    return t === "number" || t === "currency" || t === "date" || t === "percent";
  }).length;

  // If row 0 is mostly numeric/dates, it's probably data, not headers
  if (typedInRow0 / nonEmpty0.length >= 0.5) return false;

  // Compare with data rows below
  const sampleData = rows.slice(1, Math.min(rows.length, 8));
  let dataTypedCols = 0;
  for (let c = 0; c < colCount; c++) {
    const typedCount = sampleData.filter((r) => {
      const t = parseCellValue(r[c] ?? "").type;
      return t === "number" || t === "currency" || t === "date" || t === "percent";
    }).length;
    if (typedCount >= Math.ceil(sampleData.length * 0.5)) {
      dataTypedCols++;
    }
  }

  // Strong header signals: bold text, horizontal rule underneath, or text row above numeric/date columns
  if (firstRowBold || hadRuleUnderHeader) return true;
  if (dataTypedCols >= 1 && typedInRow0 === 0) return true;

  // Short concise column titles (< 32 chars avg)
  const avgLen0 =
    nonEmpty0.reduce((sum, c) => sum + c.trim().length, 0) / nonEmpty0.length;
  return avgLen0 <= 26 && typedInRow0 === 0;
}

function clusterTokensIntoRows(tokens: PdfToken[]): VisualRow[] {
  if (tokens.length === 0) return [];
  const medFont = median(tokens.map((t) => t.fontSize), 10);

  const sorted = [...tokens].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > Math.max(3, medFont * 0.45)) return ya - yb;
    return a.x0 - b.x0;
  });

  const groups: { yCenter: number; tol: number; items: PdfToken[] }[] = [];
  for (const tok of sorted) {
    const yc = (tok.y0 + tok.y1) / 2;
    const tol = Math.max(3.5, Math.min(tok.fontSize, medFont) * 0.52);
    let best: (typeof groups)[number] | null = null;
    let bestDist = Infinity;
    for (const g of groups) {
      const d = Math.abs(g.yCenter - yc);
      if (d <= Math.max(g.tol, tol) && d < bestDist) {
        bestDist = d;
        best = g;
      }
    }
    if (best) {
      best.items.push(tok);
      best.yCenter =
        (best.yCenter * (best.items.length - 1) + yc) / best.items.length;
    } else {
      groups.push({ yCenter: yc, tol, items: [tok] });
    }
  }

  groups.sort((a, b) => a.yCenter - b.yCenter);

  return groups
    .map((g) => {
      const items = g.items.sort((a, b) => a.x0 - b.x0);
      const y0 = Math.min(...items.map((i) => i.y0));
      const y1 = Math.max(...items.map((i) => i.y1));
      return {
        y0,
        y1,
        yCenter: (y0 + y1) / 2,
        fontSize: median(items.map((i) => i.fontSize), medFont),
        isBold: isRowMostlyBold(items),
        tokens: items,
      };
    })
    .filter((row) => {
      const text = joinTokensInOrder(row.tokens);
      return text.length > 0 && !PAGE_FOOTER_RE.test(text);
    });
}

interface RowCellSegment {
  text: string;
  x0: number;
  x1: number;
  tokens: PdfToken[];
}

function splitVisualRowIntoSegments(
  row: VisualRow,
  pageWidth: number
): RowCellSegment[] {
  const items = row.tokens;
  if (items.length === 0) return [];

  let totalW = 0;
  let totalChars = 0;
  for (const it of items) {
    const len = it.text.trim().length;
    if (len > 0 && it.x1 > it.x0) {
      totalW += it.x1 - it.x0;
      totalChars += len;
    }
  }
  const avgCharW = totalChars > 0 ? totalW / totalChars : row.fontSize * 0.5;
  const colGapThreshold = Math.max(10, avgCharW * 2.1, pageWidth * 0.018);

  const segments: RowCellSegment[] = [];
  let bucket: PdfToken[] = [items[0]];
  let currX0 = items[0].x0;
  let currX1 = items[0].x1;

  for (let i = 1; i < items.length; i++) {
    const it = items[i];
    const gap = it.x0 - currX1;
    if (gap >= colGapThreshold) {
      segments.push({
        text: joinTokensInOrder(bucket),
        x0: currX0,
        x1: currX1,
        tokens: bucket,
      });
      bucket = [it];
      currX0 = it.x0;
      currX1 = it.x1;
    } else {
      bucket.push(it);
      currX1 = Math.max(currX1, it.x1);
    }
  }
  segments.push({
    text: joinTokensInOrder(bucket),
    x0: currX0,
    x1: currX1,
    tokens: bucket,
  });

  return segments.filter((s) => s.text.length > 0);
}

/**
 * Computes global column intervals [b0, b1, ..., bK] for a borderless table block
 * using 1D horizontal whitespace projection ("vertical river" detection).
 * Handles variable column widths AND right-aligned numeric columns cleanly.
 */
function detectColumnBoundsByProjection(
  rowSegments: RowCellSegment[][],
  pageWidth: number
): number[] {
  const allSegs = rowSegments.flat();
  if (allSegs.length === 0) return [0, pageWidth];

  const minX = Math.max(0, Math.floor(Math.min(...allSegs.map((s) => s.x0)) - 2));
  const maxX = Math.ceil(Math.max(...allSegs.map((s) => s.x1)) + 2);
  const span = Math.max(1, maxX - minX);

  // Use 2px resolution bins for speed and crisp gutter precision
  const binSize = span > 1200 ? 3 : 2;
  const numBins = Math.ceil(span / binSize);
  const occupancy = new Uint16Array(numBins);

  // Ignore wide spanning banner segments (width > 55% of table span) when finding column gutters
  const regularSegs = allSegs.filter((s) => s.x1 - s.x0 <= span * 0.55);
  const sourceSegs = regularSegs.length >= 4 ? regularSegs : allSegs;

  for (const seg of sourceSegs) {
    // Slightly inset edges by 1px so adjacent tight columns don't bleed together
    const s0 = Math.max(0, Math.floor((seg.x0 + 1 - minX) / binSize));
    const s1 = Math.min(numBins - 1, Math.floor((seg.x1 - 1 - minX) / binSize));
    for (let b = s0; b <= s1; b++) {
      occupancy[b]++;
    }
  }

  // Allow tiny noise (1 stray overhanging row out of >= 10 rows) to still form a clean gutter
  const rowCount = rowSegments.length;
  const maxGutterOccupancy = rowCount >= 12 ? 1 : 0;
  const minGutterWidthPx = Math.max(5, Math.min(12, span * 0.009));
  const minGutterBins = Math.max(2, Math.floor(minGutterWidthPx / binSize));

  const dividers: number[] = [];
  let inGutter = false;
  let gutterStart = 0;

  for (let b = 0; b < numBins; b++) {
    const isEmpty = occupancy[b] <= maxGutterOccupancy;
    if (isEmpty && !inGutter) {
      inGutter = true;
      gutterStart = b;
    } else if (!isEmpty && inGutter) {
      const gutterLen = b - gutterStart;
      // Ignore leading gutter at index 0
      if (gutterStart > 0 && gutterLen >= minGutterBins) {
        const midBin = (gutterStart + b) / 2;
        dividers.push(minX + midBin * binSize);
      }
      inGutter = false;
    }
  }

  const bounds = [minX, ...dividers, maxX];

  // If projection found only 1 column because columns overlap slightly across rows,
  // fallback to clustering left/right segment edges
  if (bounds.length <= 2) {
    const maxSegsInRow = Math.max(...rowSegments.map((r) => r.length));
    if (maxSegsInRow >= 2) {
      const starts = sourceSegs.map((s) => s.x0).sort((a, b) => a - b);
      const tol = Math.max(18, span * 0.045);
      const anchors: number[] = [];
      for (const x of starts) {
        const last = anchors[anchors.length - 1];
        if (last !== undefined && Math.abs(x - last) <= tol) {
          anchors[anchors.length - 1] = (last + x) / 2;
        } else {
          anchors.push(x);
        }
      }
      if (anchors.length >= 2) {
        const fallbackBounds = [minX];
        for (let i = 1; i < anchors.length; i++) {
          fallbackBounds.push((anchors[i - 1] + anchors[i]) / 2);
        }
        fallbackBounds.push(maxX);
        return fallbackBounds;
      }
    }
  }

  return bounds;
}

/**
 * Cleans an extracted table grid:
 * 1. Merges detached currency-symbol columns ("$" | "1.250,00" -> "$ 1.250,00")
 * 2. Removes completely empty columns while keeping merge coordinates accurate
 */
function cleanupTableGrid(
  rows: string[][],
  merges: TableMergeRange[]
): { rows: string[][]; merges: TableMergeRange[] } {
  if (rows.length === 0) return { rows: [], merges: [] };
  let grid = rows.map((r) => [...r]);
  let currentMerges = merges.map((m) => ({ ...m }));

  // Step 1: Merge standalone currency symbol columns into the immediately following numeric column
  const colCount = grid[0].length;
  for (let c = 0; c < colCount - 1; c++) {
    let symbolRows = 0;
    let nonEmptyRows = 0;
    let numericRightMatches = 0;

    for (let r = 0; r < grid.length; r++) {
      const left = (grid[r][c] ?? "").trim();
      const right = (grid[r][c + 1] ?? "").trim();
      if (!left) continue;
      nonEmptyRows++;
      if (STANDALONE_CURRENCY_RE.test(left)) {
        symbolRows++;
        if (parseCellValue(right).type === "number") {
          numericRightMatches++;
        }
      }
    }

    if (
      symbolRows >= 2 &&
      symbolRows / Math.max(1, nonEmptyRows) >= 0.7 &&
      numericRightMatches >= 1
    ) {
      for (let r = 0; r < grid.length; r++) {
        const left = (grid[r][c] ?? "").trim();
        const right = (grid[r][c + 1] ?? "").trim();
        if (STANDALONE_CURRENCY_RE.test(left) && right) {
          grid[r][c + 1] = `${left} ${right}`;
          grid[r][c] = "";
        } else if (left && !right && r === 0) {
          // Carry header over if left had the column title
          grid[r][c + 1] = left;
          grid[r][c] = "";
        }
      }
    }
  }

  // Step 2: Remove completely empty columns & remap merge column indices
  const keptCols: number[] = [];
  for (let c = 0; c < grid[0].length; c++) {
    if (grid.some((r) => (r[c] ?? "").trim().length > 0)) {
      keptCols.push(c);
    }
  }

  if (keptCols.length === 0) return { rows: [], merges: [] };

  const colMap = new Map<number, number>();
  keptCols.forEach((oldC, newC) => colMap.set(oldC, newC));

  grid = grid.map((r) => keptCols.map((c) => r[c] ?? ""));

  const remappedMerges: TableMergeRange[] = [];
  for (const m of currentMerges) {
    let startC: number | undefined;
    let endC: number | undefined;
    for (let c = m.startCol; c <= m.endCol; c++) {
      const mapped = colMap.get(c);
      if (mapped !== undefined) {
        if (startC === undefined) startC = mapped;
        endC = mapped;
      }
    }
    if (
      startC !== undefined &&
      endC !== undefined &&
      (endC > startC || m.endRow > m.startRow)
    ) {
      remappedMerges.push({
        startRow: m.startRow,
        endRow: m.endRow,
        startCol: startC,
        endCol: endC,
      });
    }
  }

  return { rows: grid, merges: remappedMerges };
}

/**
 * Merges wrapped multi-line continuation rows (e.g., a long product description wrapping
 * onto a second line with empty numeric/date columns).
 */
function mergeWrappedContinuationRows(
  rows: string[][],
  rowHeightsY: Array<{ y0: number; y1: number }>,
  merges: TableMergeRange[],
  medFont: number
): { rows: string[][]; merges: TableMergeRange[] } {
  if (rows.length < 3 || rows[0].length < 2) {
    return { rows, merges };
  }

  const colTypes = inferColumnTypes(rows, true);
  const typedColIndices = new Set(
    colTypes
      .map((t, idx) => (t !== "text" && t !== "empty" ? idx : -1))
      .filter((idx) => idx >= 0)
  );
  if (typedColIndices.size === 0) {
    return { rows, merges };
  }

  const mergeRowSet = new Set(merges.map((m) => m.startRow));
  const outRows: string[][] = [rows[0]];
  const oldToNewRow = new Map<number, number>([[0, 0]]);

  for (let r = 1; r < rows.length; r++) {
    const curr = rows[r];
    const prevY = rowHeightsY[r - 1];
    const currY = rowHeightsY[r];
    const vertGap = prevY && currY ? currY.y0 - prevY.y1 : Infinity;

    const filledIndices = curr
      .map((v, idx) => (v.trim().length > 0 ? idx : -1))
      .filter((idx) => idx >= 0);

    const isContinuation =
      r >= 2 &&
      !mergeRowSet.has(r) &&
      !mergeRowSet.has(r - 1) &&
      filledIndices.length === 1 &&
      !typedColIndices.has(filledIndices[0]) &&
      vertGap <= medFont * 0.85 &&
      outRows[outRows.length - 1][filledIndices[0]].trim().length > 0;

    if (isContinuation) {
      const col = filledIndices[0];
      const prevCell = outRows[outRows.length - 1][col];
      outRows[outRows.length - 1][col] = prevCell.endsWith("-") && !prevCell.endsWith(" -")
        ? `${prevCell.slice(0, -1)}${curr[col].trim()}`
        : `${prevCell} ${curr[col].trim()}`;
    } else {
      oldToNewRow.set(r, outRows.length);
      outRows.push([...curr]);
    }
  }

  const updatedMerges: TableMergeRange[] = [];
  for (const m of merges) {
    const nr = oldToNewRow.get(m.startRow);
    if (nr !== undefined) {
      updatedMerges.push({ ...m, startRow: nr, endRow: nr });
    }
  }

  return { rows: outRows, merges: updatedMerges };
}

/**
 * Detects and reconstructs one or more independent borderless tables on a page
 * from remaining (non-vector-grid) tokens.
 */
function extractBorderlessTablesFromTokens(
  tokens: PdfToken[],
  hSegments: HorizontalSegment[],
  pageWidth: number,
  pageNumber: number,
  method: ExtractionMethod,
  options?: {
    requireMultiColumn?: boolean;
    hybridDuplicatesFiltered?: number;
  }
): ExtractedTable[] {
  const requireMultiColumn = Boolean(options?.requireMultiColumn);
  const hybridDuplicatesFiltered = options?.hybridDuplicatesFiltered ?? 0;
  const visualRows = clusterTokensIntoRows(tokens);
  if (visualRows.length === 0) return [];

  const medFont = median(visualRows.map((r) => r.fontSize), 10);
  const rowSegments = visualRows.map((r) => splitVisualRowIntoSegments(r, pageWidth));

  // Partition visual rows into independent candidate table regions
  const candidateBlocks: number[][] = [];
  let currentBlock: number[] = [];

  for (let i = 0; i < visualRows.length; i++) {
    const segCount = rowSegments[i].length;
    const prevRow = i > 0 ? visualRows[i - 1] : null;
    const vertGap = prevRow ? visualRows[i].y0 - prevRow.y1 : 0;

    const isLargeTitle =
      segCount === 1 &&
      (visualRows[i].fontSize >= medFont * 1.25 ||
        (visualRows[i].isBold && vertGap > medFont * 1.6));

    // Start a new block on large vertical gap (>= 3.2x font height) or a standalone section title
    const shouldSplit =
      currentBlock.length > 0 && (vertGap > medFont * 3.2 || isLargeTitle);

    if (shouldSplit) {
      candidateBlocks.push(currentBlock);
      currentBlock = [];
    }

    if (segCount >= 2) {
      currentBlock.push(i);
    } else if (
      currentBlock.length > 0 &&
      !isLargeTitle &&
      vertGap <= medFont * 1.4 &&
      // Keep single-segment rows inside an active table (e.g. wrapped description or group subheader)
      i + 1 < visualRows.length &&
      rowSegments[i + 1].length >= 2 &&
      visualRows[i + 1].y0 - visualRows[i].y1 <= medFont * 2.2
    ) {
      currentBlock.push(i);
    } else if (currentBlock.length > 0) {
      candidateBlocks.push(currentBlock);
      currentBlock = [];
    }
  }
  if (currentBlock.length > 0) {
    candidateBlocks.push(currentBlock);
  }

  // Keep blocks that have at least 2 multi-column rows (real tabular structure)
  const validBlocks = candidateBlocks.filter((indices) => {
    const multiColRows = indices.filter((idx) => rowSegments[idx].length >= 2).length;
    return multiColRows >= 2;
  });

  // Only allow single-column prose fallback when explicitly permitted (never on pages
  // that already extracted a clean vector table, to avoid exporting metadata/titles as fake tables!)
  const blocksToBuild =
    validBlocks.length > 0
      ? validBlocks
      : !requireMultiColumn && visualRows.length >= 2
        ? [visualRows.map((_, idx) => idx)]
        : [];

  const extracted: ExtractedTable[] = [];

  blocksToBuild.forEach((indices, blockIdx) => {
    const blockVisualRows = indices.map((idx) => visualRows[idx]);
    const blockSegRows = indices.map((idx) => rowSegments[idx]);
    const colBounds = detectColumnBoundsByProjection(blockSegRows, pageWidth);
    const numCols = Math.max(1, colBounds.length - 1);

    const rawGrid: string[][] = [];
    const merges: TableMergeRange[] = [];
    let raggedRowCount = 0;

    // Dominant segment count for ragged-row tracking
    const segCounts = blockSegRows.map((s) => s.length);
    const dominantCols = Math.max(2, Math.round(median(segCounts, numCols)));

    blockSegRows.forEach((segs, rIdx) => {
      if (numCols >= 2 && segs.length > 0 && Math.abs(segs.length - dominantCols) >= 2) {
        raggedRowCount++;
      }

      const row = Array<string>(numCols).fill("");
      const occupiedCols = new Set<number>();

      // Map each segment to the column(s) it covers
      const segColSpans: Array<{ seg: RowCellSegment; startCol: number; endCol: number }> = [];

      for (const seg of segs) {
        const cx = (seg.x0 + seg.x1) / 2;
        let startCol = numCols - 1;
        let endCol = 0;

        for (let c = 0; c < numCols; c++) {
          const b0 = colBounds[c];
          const b1 = colBounds[c + 1];
          const overlap = Math.min(seg.x1, b1) - Math.max(seg.x0, b0);
          const colW = Math.max(1, b1 - b0);
          const segW = Math.max(1, seg.x1 - seg.x0);
          if (overlap > Math.min(colW, segW) * 0.25 || (cx >= b0 && cx <= b1)) {
            startCol = Math.min(startCol, c);
            endCol = Math.max(endCol, c);
          }
        }

        if (startCol > endCol) {
          // Nearest column center fallback
          let bestC = 0;
          let bestDist = Infinity;
          for (let c = 0; c < numCols; c++) {
            const d = Math.abs((colBounds[c] + colBounds[c + 1]) / 2 - cx);
            if (d < bestDist) {
              bestDist = d;
              bestC = c;
            }
          }
          startCol = bestC;
          endCol = bestC;
        }

        segColSpans.push({ seg, startCol, endCol });
      }

      for (const item of segColSpans) {
        const { seg, startCol, endCol } = item;
        // Detect horizontal merged cell (e.g., group header spanning multiple columns with no conflicts)
        const spansMultiple = endCol > startCol && segs.length < numCols;
        const canMerge =
          spansMultiple &&
          !segColSpans.some(
            (other) =>
              other !== item &&
              other.startCol <= endCol &&
              other.endCol >= startCol
          );

        if (canMerge) {
          row[startCol] = row[startCol] ? `${row[startCol]} ${seg.text}` : seg.text;
          for (let c = startCol; c <= endCol; c++) occupiedCols.add(c);
          merges.push({
            startRow: rIdx,
            endRow: rIdx,
            startCol,
            endCol,
          });
        } else {
          // Place in primary column containing segment center
          const cx = (seg.x0 + seg.x1) / 2;
          let targetCol = startCol;
          for (let c = startCol; c <= endCol; c++) {
            if (cx >= colBounds[c] && cx <= colBounds[c + 1]) {
              targetCol = c;
              break;
            }
          }
          row[targetCol] = row[targetCol]
            ? `${row[targetCol]} ${seg.text}`
            : seg.text;
          occupiedCols.add(targetCol);
        }
      }

      if (occupiedCols.size > 0) {
        rawGrid.push(row);
      }
    });

    if (rawGrid.length === 0) return;

    const cleaned = cleanupTableGrid(rawGrid, merges);
    if (cleaned.rows.length === 0) return;

    const mergedWrap = mergeWrappedContinuationRows(
      cleaned.rows,
      blockVisualRows.map((vr) => ({ y0: vr.y0, y1: vr.y1 })),
      cleaned.merges,
      medFont
    );

    // Check if there is a horizontal PDF rule immediately under row 0
    const row0Y1 = blockVisualRows[0]?.y1 ?? 0;
    const row1Y0 = blockVisualRows[1]?.y0 ?? row0Y1 + 20;
    const hadRuleUnderHeader = hSegments.some(
      (h) => h.y >= row0Y1 - 3 && h.y <= row1Y0 + 3 && h.x1 - h.x0 >= pageWidth * 0.25
    );

    const hasDetectedHeader = detectHeaderRow(
      mergedWrap.rows,
      blockVisualRows[0]?.isBold ?? false,
      hadRuleUnderHeader
    );

    const columnTypes = inferColumnTypes(mergedWrap.rows, hasDetectedHeader);
    const ocrConfidences = blockVisualRows
      .flatMap((vr) => vr.tokens)
      .map((t) => t.confidence)
      .filter((c): c is number => typeof c === "number");

    const quality = validateExtractedTable({
      rows: mergedWrap.rows,
      hasDetectedHeader,
      columnTypes,
      method,
      raggedRowCount,
      ocrWordConfidences: ocrConfidences,
      hybridDuplicatesFiltered,
    });

    extracted.push({
      id: `p${pageNumber}-b${blockIdx}`,
      name: `Tabla ${blockIdx + 1} (Pág. ${pageNumber})`,
      pages: [pageNumber],
      method,
      hasDetectedHeader,
      rows: mergedWrap.rows,
      merges: mergedWrap.merges,
      columnTypes,
      quality,
      rawDiagnostics: {
        raggedRowCount,
        ocrWordConfidences: ocrConfidences,
        columnBounds: colBounds,
        hybridDuplicatesFiltered,
      },
    });
  });

  return extracted;
}

/**
 * Reconstructs all independent tables on a single page, prioritizing exact
 * PDF vector grids (and scanned raster grids) where present, then geometric
 * projection for borderless tables.
 */
export function reconstructTablesOnPage(params: {
  tokens: PdfToken[];
  vectorGeometry: PageVectorGeometry;
  pageWidth: number;
  pageNumber: number;
  isOcrPage: boolean;
  extraGridRegions?: Array<{ region: VectorGridRegion; method: ExtractionMethod }>;
  requireMultiColumn?: boolean;
  hybridDuplicatesFiltered?: number;
}): ExtractedTable[] {
  const {
    tokens,
    vectorGeometry,
    pageWidth,
    pageNumber,
    isOcrPage,
    extraGridRegions = [],
    requireMultiColumn = false,
    hybridDuplicatesFiltered = 0,
  } = params;
  if (tokens.length === 0) return [];

  const pageTables: Array<{ sortY: number; table: ExtractedTable }> = [];
  const consumed = new Set<PdfToken>();

  // 1. Extract tables inside explicit PDF vector grids first
  if (vectorGeometry.gridRegions.length > 0) {
    for (const region of vectorGeometry.gridRegions) {
      const res = extractTableFromVectorGrid(
        region,
        tokens,
        pageNumber,
        isOcrPage ? "hybrid" : "vector-grid",
        hybridDuplicatesFiltered
      );
      if (res) {
        res.usedTokens.forEach((t) => consumed.add(t));
        pageTables.push({ sortY: region.y0, table: res.table });
      }
    }
  }

  // 2. Extract tables from scanned raster grid regions (detected inside OCR images)
  for (const extra of extraGridRegions) {
    const remainingForExtra = tokens.filter((t) => !consumed.has(t));
    const res = extractTableFromVectorGrid(
      extra.region,
      remainingForExtra,
      pageNumber,
      extra.method,
      hybridDuplicatesFiltered
    );
    if (res) {
      res.usedTokens.forEach((t) => consumed.add(t));
      pageTables.push({ sortY: extra.region.y0, table: res.table });
    }
  }

  // 3. Extract borderless tables from remaining tokens
  const remaining = tokens.filter((t) => !consumed.has(t));
  if (remaining.length > 0) {
    // If we already found a strong vector grid table on this page, require >= 3 rows
    // with real multi-column alignment for any extra borderless tables so small metadata
    // headers like "MODEL NAME / JOB No." don't become noisy extra sheets!
    const alreadyHasGrid = pageTables.length > 0;
    const borderless = extractBorderlessTablesFromTokens(
      remaining,
      vectorGeometry.hSegments,
      pageWidth,
      pageNumber,
      isOcrPage ? "ocr" : "geometric",
      {
        requireMultiColumn: requireMultiColumn || alreadyHasGrid,
        hybridDuplicatesFiltered,
      }
    );
    borderless.forEach((tbl, idx) => {
      // Skip tiny 2-row key-value metadata headers when a real vector table exists on the same page
      if (alreadyHasGrid && tbl.rows.length <= 2 && tbl.rows[0].length <= 3) {
        return;
      }
      pageTables.push({ sortY: 10000 + idx, table: tbl });
    });
  }

  pageTables.sort((a, b) => a.sortY - b.sortY);
  return pageTables.map((item) => item.table);
}

/**
 * Stitches multi-page tables seamlessly when the last table of Page N continues
 * onto the first table of Page N+1 with matching column structure or repeated headers.
 */
export function stitchMultiPageTables(
  tablesByPage: ExtractedTable[][]
): ExtractedTable[] {
  const flat: ExtractedTable[] = [];

  for (let p = 0; p < tablesByPage.length; p++) {
    const currPageTables = tablesByPage[p];
    for (let tIdx = 0; tIdx < currPageTables.length; tIdx++) {
      const candidate = currPageTables[tIdx];
      const prev = flat[flat.length - 1];

      const isContinuationCandidate =
        tIdx === 0 &&
        prev !== undefined &&
        prev.pages[prev.pages.length - 1] === candidate.pages[0] - 1 &&
        prev.rows[0]?.length >= 2 &&
        prev.rows[0].length === candidate.rows[0]?.length;

      let shouldMerge = false;
      let dropCandidateFirstRow = false;

      if (isContinuationCandidate) {
        const prevHeaderSig = prev.rows[0]
          .map((c) => c.trim().toLowerCase())
          .join("|");
        const candFirstSig = candidate.rows[0]
          .map((c) => c.trim().toLowerCase())
          .join("|");

        if (prev.hasDetectedHeader && prevHeaderSig === candFirstSig) {
          // Identical repeated header across pages -> definite multi-page continuation!
          shouldMerge = true;
          dropCandidateFirstRow = true;
        } else if (!candidate.hasDetectedHeader) {
          // Matching column count & compatible column types (continuation without repeated header)
          const matchingTypes = prev.columnTypes.filter(
            (type, idx) =>
              type === candidate.columnTypes[idx] ||
              type === "text" ||
              candidate.columnTypes[idx] === "text"
          ).length;
          if (matchingTypes / prev.columnTypes.length >= 0.8) {
            shouldMerge = true;
            dropCandidateFirstRow = false;
          }
        }
      }

      if (shouldMerge && prev) {
        const rowOffset = prev.rows.length;
        const rowsToAppend = dropCandidateFirstRow
          ? candidate.rows.slice(1)
          : candidate.rows;

        const mergedRows = [...prev.rows, ...rowsToAppend];
        const appendedMerges: TableMergeRange[] = candidate.merges
          .filter((m) => !dropCandidateFirstRow || m.startRow > 0)
          .map((m) => ({
            startRow: m.startRow - (dropCandidateFirstRow ? 1 : 0) + rowOffset,
            endRow: m.endRow - (dropCandidateFirstRow ? 1 : 0) + rowOffset,
            startCol: m.startCol,
            endCol: m.endCol,
          }));

        const mergedMethod: ExtractionMethod =
          prev.method === candidate.method ? prev.method : "hybrid";
        const mergedPages = [...prev.pages, ...candidate.pages];
        const mergedRagged =
          prev.rawDiagnostics.raggedRowCount +
          candidate.rawDiagnostics.raggedRowCount;
        const mergedOcrConfs = [
          ...prev.rawDiagnostics.ocrWordConfidences,
          ...candidate.rawDiagnostics.ocrWordConfidences,
        ];
        const mergedDups =
          prev.rawDiagnostics.hybridDuplicatesFiltered +
          candidate.rawDiagnostics.hybridDuplicatesFiltered;
        const columnTypes = inferColumnTypes(mergedRows, prev.hasDetectedHeader);

        prev.rows = mergedRows;
        prev.merges = [...prev.merges, ...appendedMerges];
        prev.pages = mergedPages;
        prev.method = mergedMethod;
        prev.columnTypes = columnTypes;
        prev.rawDiagnostics.raggedRowCount = mergedRagged;
        prev.rawDiagnostics.ocrWordConfidences = mergedOcrConfs;
        prev.rawDiagnostics.hybridDuplicatesFiltered = mergedDups;
        prev.quality = validateExtractedTable({
          rows: mergedRows,
          hasDetectedHeader: prev.hasDetectedHeader,
          columnTypes,
          method: mergedMethod,
          raggedRowCount: mergedRagged,
          ocrWordConfidences: mergedOcrConfs,
          hybridDuplicatesFiltered: mergedDups,
        });
      } else {
        flat.push(candidate);
      }
    }
  }

  // Assign clean user-friendly table names
  return flat.map((tbl, idx) => {
    const pageLabel =
      tbl.pages.length === 1
        ? `Pág. ${tbl.pages[0]}`
        : `Págs. ${tbl.pages[0]}–${tbl.pages[tbl.pages.length - 1]}`;
    return {
      ...tbl,
      id: `table-${idx + 1}`,
      name: `Tabla ${idx + 1} (${pageLabel})`,
    };
  });
}
