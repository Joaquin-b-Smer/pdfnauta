"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { isGarbledText } from "@/lib/pdf-to-excel/deduplicator";
import type { PdfToken } from "@/lib/pdf-to-excel/types";
import type {
  CellAlignment,
  NativePageExtraction,
  StructuredBlock,
} from "@/lib/pdf-to-word/types";

interface LineCell {
  text: string;
  x0: number;
  x1: number;
}

interface VisualLine {
  y0: number;
  y1: number;
  yCenter: number;
  x0: number;
  x1: number;
  fontSize: number;
  isBold: boolean;
  cells: LineCell[];
  fullText: string;
}

const LIST_MARKER_REGEX = /^([•●▪◦‣–—\-*]|\d+[.)]|[a-zA-Z][.)])\s+(.+)$/;

function median(values: number[]): number {
  if (values.length === 0) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function cleanJoinedText(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([¿¡(])\s+/g, "$1")
    .trim();
}

/**
 * Extracts digital PDF text tokens with exact coordinates while:
 * 1. Filtering garbled non-Unicode glyph noise.
 * 2. Deduplicating faux-bold overstrike spans printed twice at the same (x, y).
 * 3. Counting rotated text items for the complexity classifier.
 */
export async function extractNativeTokensFromPage(
  page: PDFPageProxy
): Promise<NativePageExtraction> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const rawTokens: PdfToken[] = [];
  let rotatedTextCount = 0;

  for (const raw of textContent.items) {
    if (!("str" in raw)) continue;
    const str = raw.str;
    if (!str || str.trim().length === 0) continue;
    if (isGarbledText(str)) continue;

    const tr = raw.transform;
    const x = typeof tr?.[4] === "number" ? tr[4] : 0;
    const yBaseline = typeof tr?.[5] === "number" ? tr[5] : 0;
    const rotSkew = typeof tr?.[1] === "number" ? Math.abs(tr[1]) : 0;
    const scaleX = typeof tr?.[0] === "number" ? Math.abs(tr[0]) : 0;
    if (rotSkew > 0.5 && rotSkew > scaleX * 0.25) {
      rotatedTextCount++;
    }

    const scaleFont =
      typeof tr?.[0] === "number" && typeof tr?.[1] === "number"
        ? Math.hypot(tr[0], tr[1])
        : 0;
    const fontSize =
      scaleFont > 0
        ? scaleFont
        : typeof raw.height === "number" && raw.height > 0
          ? raw.height
          : 10;
    const totalW =
      typeof raw.width === "number" && raw.width > 0
        ? raw.width
        : str.length * fontSize * 0.5;
    const isBold =
      "fontName" in raw && typeof raw.fontName === "string"
        ? /(bold|black|heavy|semi|demi)/i.test(raw.fontName)
        : false;

    const y1 = viewport.height - yBaseline;
    const y0 = y1 - fontSize;

    const parts = str.split(/(\t|\s{2,})/);
    if (parts.length <= 1) {
      rawTokens.push({
        text: str.trim(),
        x0: x,
        y0,
        x1: x + totalW,
        y1,
        fontSize,
        isBold,
        source: "digital",
      });
    } else {
      let charCursor = 0;
      const totalLen = Math.max(1, str.length);
      for (const part of parts) {
        const partLen = part.length;
        if (part.trim().length > 0) {
          const px0 = x + (charCursor / totalLen) * totalW;
          const px1 = x + ((charCursor + partLen) / totalLen) * totalW;
          rawTokens.push({
            text: part.trim(),
            x0: px0,
            y0,
            x1: px1,
            y1,
            fontSize,
            isBold,
            source: "digital",
          });
        }
        charCursor += partLen;
      }
    }
  }

  // Deduplicate exact overstrike faux-bold spans (same text at nearly identical x, y)
  const tokens: PdfToken[] = [];
  let duplicateOverstrikeCount = 0;
  for (const tok of rawTokens) {
    const dup = tokens.find(
      (ex) =>
        ex.text === tok.text &&
        Math.abs(ex.x0 - tok.x0) <= 2.2 &&
        Math.abs(ex.y0 - tok.y0) <= 2.2
    );
    if (dup) {
      dup.isBold = true;
      duplicateOverstrikeCount++;
      continue;
    }
    tokens.push(tok);
  }

  const meaningfulChars = tokens.reduce(
    (sum, t) => sum + t.text.replace(/\s+/g, "").length,
    0
  );

  return {
    tokens,
    pageWidth: viewport.width,
    pageHeight: viewport.height,
    meaningfulChars,
    rotatedTextCount,
    duplicateOverstrikeCount,
  };
}

/**
 * Filters out isolated standalone page numbers tucked into the very top/bottom page margin.
 */
function filterStandalonePageNumbers(
  tokens: PdfToken[],
  pageHeight: number
): PdfToken[] {
  if (tokens.length < 4) return tokens;
  return tokens.filter((t) => {
    const trimmed = t.text.trim();
    const isPageNum = /^\d{1,4}$/.test(trimmed);
    if (!isPageNum) return true;
    const nearBottom = t.y1 >= pageHeight * 0.945;
    const nearTop = t.y0 <= pageHeight * 0.04;
    return !(nearBottom || nearTop);
  });
}

function buildVisualLines(tokens: PdfToken[], pageWidth: number): VisualLine[] {
  if (tokens.length === 0) return [];

  const medFont = median(tokens.map((t) => t.fontSize).filter((s) => s > 0));
  const sorted = [...tokens].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > Math.max(3, medFont * 0.45)) return ya - yb;
    return a.x0 - b.x0;
  });

  const rawLines: { yCenter: number; tolerance: number; items: PdfToken[] }[] = [];
  for (const tok of sorted) {
    const yc = (tok.y0 + tok.y1) / 2;
    const tol = Math.max(3.5, Math.min(tok.fontSize, medFont) * 0.5);
    let matched: (typeof rawLines)[number] | null = null;
    let bestDist = Infinity;
    for (const line of rawLines) {
      const dist = Math.abs(line.yCenter - yc);
      if (dist <= Math.max(line.tolerance, tol) && dist < bestDist) {
        bestDist = dist;
        matched = line;
      }
    }
    if (matched) {
      matched.items.push(tok);
      const count = matched.items.length;
      matched.yCenter = (matched.yCenter * (count - 1) + yc) / count;
    } else {
      rawLines.push({ yCenter: yc, tolerance: tol, items: [tok] });
    }
  }

  rawLines.sort((a, b) => a.yCenter - b.yCenter);

  const visualLines: VisualLine[] = [];
  for (const rawLine of rawLines) {
    const items = rawLine.items.sort((a, b) => a.x0 - b.x0);
    let totalW = 0;
    let totalChars = 0;
    for (const it of items) {
      const len = it.text.trim().length;
      if (len > 0 && it.x1 > it.x0) {
        totalW += it.x1 - it.x0;
        totalChars += len;
      }
    }
    const lineFont = median(items.map((i) => i.fontSize).filter((s) => s > 0));
    const avgCharW = totalChars > 0 ? totalW / totalChars : lineFont * 0.5;
    // Higher column gap threshold prevents normal justified text or bullet markers from splitting into columns
    const colGapThreshold = Math.max(18, avgCharW * 3.1, pageWidth * 0.04);
    const spaceGapThreshold = Math.max(1.2, avgCharW * 0.25);

    const cells: LineCell[] = [];
    let currText = "";
    let currX0 = items[0].x0;
    let currX1 = items[0].x1;

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const cleaned = it.text.trim();
      if (!cleaned) continue;

      if (currText.length === 0) {
        currText = cleaned;
        currX0 = it.x0;
        currX1 = it.x1;
        continue;
      }

      const gap = it.x0 - currX1;
      const prevWasStandaloneMarker = /^([•●▪◦‣–—\-*]|\d+[.)]|[a-zA-Z][.)])$/.test(
        currText
      );
      if (gap >= colGapThreshold && !prevWasStandaloneMarker) {
        cells.push({
          text: cleanJoinedText(currText),
          x0: currX0,
          x1: currX1,
        });
        currText = cleaned;
        currX0 = it.x0;
        currX1 = it.x1;
      } else {
        const needsSpace =
          gap >= spaceGapThreshold ||
          prevWasStandaloneMarker ||
          (gap > -1 && !/^[.,;:!?)]/.test(cleaned));
        currText += needsSpace ? ` ${cleaned}` : cleaned;
        currX1 = Math.max(currX1, it.x1);
      }
    }

    if (currText.trim().length > 0) {
      cells.push({
        text: cleanJoinedText(currText),
        x0: currX0,
        x1: currX1,
      });
    }

    if (cells.length === 0) continue;

    const y0 = Math.min(...items.map((i) => i.y0));
    const y1 = Math.max(...items.map((i) => i.y1));
    const x0 = Math.min(...items.map((i) => i.x0));
    const x1 = Math.max(...items.map((i) => i.x1));
    const boldChars = items
      .filter((i) => i.isBold)
      .reduce((acc, i) => acc + i.text.trim().length, 0);
    const isBold = totalChars > 0 && boldChars / totalChars >= 0.65;

    visualLines.push({
      y0,
      y1,
      yCenter: (y0 + y1) / 2,
      x0,
      x1,
      fontSize: lineFont,
      isBold,
      cells,
      fullText: cleanJoinedText(cells.map((c) => c.text).join(" ")),
    });
  }

  return visualLines;
}

function inferLineAlignment(
  line: VisualLine,
  pageWidth: number,
  bodyLeftX: number
): CellAlignment {
  const lineWidth = line.x1 - line.x0;
  if (lineWidth >= pageWidth * 0.72) return "left";
  const centerRatio = ((line.x0 + line.x1) / 2) / Math.max(1, pageWidth);
  const leftMargin = line.x0;
  const rightMargin = Math.max(0, pageWidth - line.x1);

  if (
    Math.abs(centerRatio - 0.5) <= 0.08 &&
    Math.abs(leftMargin - rightMargin) <= pageWidth * 0.14 &&
    line.x0 > bodyLeftX + 18
  ) {
    return "center";
  }
  if (centerRatio >= 0.7 && rightMargin < leftMargin * 0.35 && line.x0 > pageWidth * 0.45) {
    return "right";
  }
  return "left";
}

/**
 * Prunes completely empty columns from a table matrix and infers per-column alignment
 * (right-aligned for numeric/currency columns, left-aligned for text).
 */
export function normalizeTableMatrix(rows: string[][]): {
  rows: string[][];
  colAlignments: CellAlignment[];
} {
  if (rows.length === 0) return { rows: [], colAlignments: [] };
  const maxCols = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => {
    const copy = r.map((c) => cleanJoinedText(c));
    while (copy.length < maxCols) copy.push("");
    return copy;
  });

  const keptColIndices: number[] = [];
  for (let c = 0; c < maxCols; c++) {
    if (padded.some((r) => r[c].length > 0)) {
      keptColIndices.push(c);
    }
  }

  const cleanedRows = padded
    .map((r) => keptColIndices.map((c) => r[c]))
    .filter((r) => r.some((cell) => cell.length > 0));

  const colCount = cleanedRows[0]?.length ?? 0;
  const colAlignments: CellAlignment[] = [];
  for (let c = 0; c < colCount; c++) {
    const dataCells = cleanedRows
      .slice(cleanedRows.length > 1 ? 1 : 0)
      .map((r) => r[c])
      .filter(Boolean);
    if (dataCells.length === 0) {
      colAlignments.push("left");
      continue;
    }
    const numericCount = dataCells.filter((val) =>
      /^[+-]?[$€£¥]?\s*\d[\d.,\s]*%?$/.test(val)
    ).length;
    if (numericCount / dataCells.length >= 0.7) {
      colAlignments.push("right");
    } else {
      colAlignments.push("left");
    }
  }

  return { rows: cleanedRows, colAlignments };
}

/**
 * Aligns borderless multi-cell lines into a validated column grid ONLY when column anchors
 * are genuinely consistent across rows (preventing photo captions or sidebars from becoming broken tables).
 */
function tryAlignBorderlessTable(
  lines: VisualLine[],
  pageWidth: number
): { rows: string[][]; colAlignments: CellAlignment[] } | null {
  if (lines.length < 3) return null;

  const allX0 = lines.flatMap((l) => l.cells.map((c) => c.x0)).sort((a, b) => a - b);
  const clusterTol = Math.max(18, pageWidth * 0.038);

  const anchors: number[] = [];
  for (const x of allX0) {
    let matchedIdx = -1;
    for (let i = 0; i < anchors.length; i++) {
      if (Math.abs(anchors[i] - x) <= clusterTol) {
        matchedIdx = i;
        break;
      }
    }
    if (matchedIdx === -1) anchors.push(x);
    else anchors[matchedIdx] = (anchors[matchedIdx] + x) / 2;
  }
  anchors.sort((a, b) => a - b);

  const maxCells = Math.max(...lines.map((l) => l.cells.length));
  if (anchors.length < 2 || anchors.length > Math.min(10, maxCells + 2)) {
    return null;
  }

  // Validate that cells snap reliably to these column anchors
  let totalCells = 0;
  let alignedCells = 0;
  const grid: string[][] = lines.map((line) => {
    const row = Array<string>(anchors.length).fill("");
    for (const cell of line.cells) {
      totalCells++;
      let bestCol = 0;
      let bestDist = Infinity;
      for (let i = 0; i < anchors.length; i++) {
        const d = Math.abs(anchors[i] - cell.x0);
        if (d < bestDist) {
          bestDist = d;
          bestCol = i;
        }
      }
      if (bestDist <= clusterTol * 1.15) alignedCells++;
      row[bestCol] = row[bestCol] ? `${row[bestCol]} ${cell.text}` : cell.text;
    }
    return row;
  });

  if (totalCells === 0 || alignedCells / totalCells < 0.72) {
    return null;
  }

  const normalized = normalizeTableMatrix(grid);
  if (normalized.rows.length < 2 || (normalized.rows[0]?.length ?? 0) < 2) {
    return null;
  }

  // Reject ultra-sparse grids (e.g. scattered diagram labels)
  const gridCells = normalized.rows.length * normalized.rows[0].length;
  const filled = normalized.rows
    .flat()
    .filter((c) => c.trim().length > 0).length;
  if (filled / Math.max(1, gridCells) < 0.45) {
    return null;
  }

  return normalized;
}

/**
 * Reconstructs clean, editable Word headings, multi-line lists/bullets, paragraphs,
 * and strictly-validated borderless tables from PDF tokens.
 */
export function reconstructTextBlocks(
  tokens: PdfToken[],
  pageWidth: number,
  pageHeight: number,
  options?: { allowBorderlessTables?: boolean }
): StructuredBlock[] {
  const allowBorderlessTables = options?.allowBorderlessTables ?? true;
  const filteredTokens = filterStandalonePageNumbers(tokens, pageHeight);
  const lines = buildVisualLines(filteredTokens, pageWidth);
  if (lines.length === 0) return [];

  const medFont = median(lines.map((l) => l.fontSize));
  const bodyLeftX = Math.min(...lines.map((l) => l.x0));
  const blocks: StructuredBlock[] = [];

  let i = 0;
  while (i < lines.length) {
    // 1. Strict borderless table detection (only when 3+ aligned multi-column rows exist)
    if (allowBorderlessTables && lines[i].cells.length >= 2) {
      let j = i;
      let multiCellCount = 0;
      while (j < lines.length) {
        const curr = lines[j];
        const prev = j > i ? lines[j - 1] : null;
        const vertGap = prev ? curr.y0 - prev.y1 : 0;
        if (prev !== null && vertGap > medFont * 2.8) break;

        if (curr.cells.length >= 2) {
          multiCellCount++;
          j++;
        } else {
          break;
        }
      }

      if (multiCellCount >= 3) {
        const tableLines = lines.slice(i, j);
        const aligned = tryAlignBorderlessTable(tableLines, pageWidth);
        if (aligned) {
          blocks.push({
            type: "table",
            y0: tableLines[0].y0,
            rows: aligned.rows,
            colAlignments: aligned.colAlignments,
            hasHeader: true,
          });
          i = j;
          continue;
        }
      }
    }

    const line = lines[i];
    const text = line.fullText.trim();
    if (!text) {
      i++;
      continue;
    }

    // 2. List & bullet items WITH multi-line continuation merging!
    const listMatch = text.match(LIST_MARKER_REGEX);
    if (listMatch) {
      const marker = listMatch[1];
      let itemText = listMatch[2].trim();
      const indentLevel = line.x0 > bodyLeftX + 12 ? 1 : 0;

      let k = i + 1;
      while (k < lines.length) {
        const next = lines[k];
        const prev = lines[k - 1];
        const nextText = next.fullText.trim();
        if (!nextText) break;
        if (LIST_MARKER_REGEX.test(nextText)) break;
        if (next.fontSize >= medFont * 1.2) break;
        if (allowBorderlessTables && next.cells.length >= 2) break;

        const vertGap = next.y0 - prev.y1;
        // Normal intra-item wrapped line spacing is <= ~1.05 * medFont
        if (vertGap > medFont * 1.05) break;

        if (itemText.endsWith("-") && !itemText.endsWith(" -")) {
          itemText = itemText.slice(0, -1) + nextText;
        } else {
          itemText = `${itemText} ${nextText}`;
        }
        k++;
      }

      blocks.push({
        type: "list",
        y0: line.y0,
        marker,
        text: cleanJoinedText(itemText),
        indentLevel,
      });
      i = k;
      continue;
    }

    // 3. Headings (merging consecutive wrapped heading lines at same size/level!)
    const isUpperTitle =
      text.length >= 3 &&
      text.length <= 75 &&
      text === text.toUpperCase() &&
      /[A-ZÁÉÍÓÚÑ]/.test(text);

    const isLevel1 = line.fontSize >= medFont * 1.38;
    const isLevel2 =
      !isLevel1 &&
      (line.fontSize >= medFont * 1.18 || (line.isBold && text.length <= 85) || isUpperTitle) &&
      !text.endsWith(".");

    if (isLevel1 || isLevel2) {
      const level: 1 | 2 = isLevel1 ? 1 : 2;
      let headingText = text;
      let k = i + 1;

      while (k < lines.length) {
        const next = lines[k];
        const prev = lines[k - 1];
        const nextText = next.fullText.trim();
        if (!nextText || LIST_MARKER_REGEX.test(nextText)) break;

        const sameFontSize = Math.abs(next.fontSize - line.fontSize) <= 1.2;
        const vertGap = next.y0 - prev.y1;
        if (!sameFontSize || vertGap > line.fontSize * 0.85) break;

        headingText = `${headingText} ${nextText}`;
        k++;
      }

      blocks.push({
        type: "heading",
        y0: line.y0,
        level,
        text: cleanJoinedText(headingText),
        alignment: inferLineAlignment(line, pageWidth, bodyLeftX),
      });
      i = k;
      continue;
    }

    // 4. Paragraphs (merging wrapped body lines cleanly)
    let paraText = text;
    let k = i + 1;
    const paraAlignment = inferLineAlignment(line, pageWidth, bodyLeftX);

    while (k < lines.length) {
      const next = lines[k];
      const prev = lines[k - 1];
      const nextText = next.fullText.trim();
      if (!nextText) break;
      if (allowBorderlessTables && next.cells.length >= 2) break;
      if (next.fontSize >= medFont * 1.18) break;
      if (LIST_MARKER_REGEX.test(nextText)) break;

      const vertGap = next.y0 - prev.y1;
      if (vertGap > medFont * 0.95) break;
      // Don't merge distinct centered cover lines (like "Manual de Instrucciones" + footer note)
      if (paraAlignment === "center" && vertGap > medFont * 0.65) break;
      if (/[.:!?]$/.test(prev.fullText.trim()) && prev.fullText.length < 52) break;

      if (paraText.endsWith("-") && !paraText.endsWith(" -")) {
        paraText = paraText.slice(0, -1) + nextText;
      } else {
        paraText = `${paraText} ${nextText}`;
      }
      k++;
    }

    blocks.push({
      type: "paragraph",
      y0: line.y0,
      text: cleanJoinedText(paraText),
      isBold: line.isBold,
      fontSizePt: line.fontSize,
      alignment: paraAlignment,
    });
    i = k;
  }

  return blocks;
}
