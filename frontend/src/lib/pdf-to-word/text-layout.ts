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
    // Normalize known Spanish PDF ligature / kerning / OCR glitches without inventing words
    .replace(/\bjLea\b/g, "¡Lea")
    .replace(/\bSi\s+il\b/g, "Si el")
    .replace(/\bINSTRUCCIONESDE\s+SEGURI(?:DAD)?\b/gi, "INSTRUCCIONES DE SEGURIDAD")
    .replace(/\bdependedel\b/gi, "depende del")
    .replace(/\bdescalcifi\s+cante\b/gi, "descalcificante")
    .replace(/\s*–>\s*/g, " → ")
    .replace(/\s*->\s*/g, " → ")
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
          prevWasStandaloneMarker ||
          (gap >= spaceGapThreshold && !/^[.,;:!?)/]/.test(cleaned) && !/\/$/.test(currText));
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

const PROTECTED_CONNECTORS = new Set([
  "A",
  "AL",
  "DE",
  "DEL",
  "EL",
  "EN",
  "LA",
  "LAS",
  "LE",
  "LO",
  "LOS",
  "NO",
  "O",
  "POR",
  "CON",
  "SIN",
  "PARA",
  "SI",
  "SÍ",
  "SU",
  "SUS",
  "UN",
  "UNA",
  "Y",
  "E",
  "U",
  "THE",
  "OF",
  "IN",
  "ON",
  "TO",
  "BY",
  "FOR",
  "AND",
  "OR",
  "NO.",
  "N°",
]);

const PROTECTED_SHORT_NOUNS = new Set([
  "MES",
  "DIA",
  "DÍA",
  "AÑO",
  "ANO",
  "FIN",
  "RED",
  "LUZ",
  "GAS",
  "SOL",
  "SUR",
  "VER",
  "DAR",
  "SER",
  "DOS",
  "UNO",
  "TRES",
  "MAS",
  "MÁS",
  "SEIS",
  "DIEZ",
  "PLAN",
  "ITEM",
  "TIPO",
  "ZONA",
  "AREA",
  "ÁREA",
  "BASE",
  "SEDE",
  "HORA",
  "DIAS",
  "DÍAS",
  "UNIT",
  "PART",
  "NAME",
  "CODE",
  "PAGE",
  "DRAW",
  "SECT",
  "DATE",
  "TOTAL",
  "PEND",
  "PERDIO",
  "PERDIÓ",
  "COD",
  "CÓD",
  "BAJA",
  "LUN",
  "MAR",
  "MIER",
  "MIERC",
  "MIERCO",
  "JUE",
  "JUEV",
  "VIE",
  "VIER",
  "SAB",
  "DOM",
]);

const SPANISH_WRAP_SUFFIX_REGEX =
  /^(?:NES|CION|CIÓN|SION|SIÓN|STA|STAS|LES|RES|TES|DES|DAD|DADES|MENTE|MIENTO|BLE|BLES|RIO|RIA|RIOS|RIAS|ERO|ERA|EROS|ERAS|NTE|NTES|DOR|DORA|ADO|ADA|IDO|IDA|ES|OS|AS|ON|ÓN|EN|AN|BRE|BRO|BRA|TAD|TUD|URA|IVO|IVA|OSO|OSA|ICO|ICA|ACIÓ|ICIÓ|UCIÓ|ECIÓ|OCIÓ|VO|VA|VOS|VAS)$/i;

const IMPOSSIBLE_SPANISH_END_REGEX =
  /(?:[BCDFGKMPQTVW]|BR|CR|DR|FR|GR|PR|TR|BL|CL|FL|GL|PL|NT|ND|NC|NG|NS|RT|RD|RC|RG|LT|LD|LC|ST|SP|SC|MP|MB|ACIÓ|ICIÓ|UCIÓ|ECIÓ|OCIÓ)$/i;

function shouldMergeNarrowCellTokens(rawW1: string, rawW2: string): boolean {
  // Never merge abbreviations ending in "." (e.g. "PEND" + "CÓD.", "15" + "DIC.")
  if (rawW1.endsWith(".") || rawW2.endsWith(".")) return false;

  // Allow trailing comma/semicolon on w2 (e.g. "CASTRONUO" + "VO,")
  const w1 = rawW1;
  const w2Clean = rawW2.replace(/[,;:!?]+$/, "");
  if (!w2Clean) return false;

  if (!/^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]+$/.test(w1) || !/^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]+$/.test(w2Clean)) {
    return false;
  }

  // Must share compatible casing (both ALL-CAPS, or lowercase continuation of Title/lower word)
  const w1AllUpper = w1 === w1.toUpperCase();
  const w2AllUpper = w2Clean === w2Clean.toUpperCase();
  const w2AllLower = w2Clean === w2Clean.toLowerCase();
  if (!(w1AllUpper && w2AllUpper) && !(!w1AllUpper && w2AllLower)) {
    return false;
  }

  const u1 = w1.toUpperCase();
  const u2 = w2Clean.toUpperCase();

  // Never merge protected prepositions/articles/abbreviations
  const w1Impossible = IMPOSSIBLE_SPANISH_END_REGEX.test(u1);
  if (PROTECTED_CONNECTORS.has(u1)) return false;
  if (PROTECTED_SHORT_NOUNS.has(u1)) return false;
  if (PROTECTED_SHORT_NOUNS.has(u2)) return false;

  // Rule 1: 1-letter orphan continuation (e.g. "SITUACIÓ" + "N", "DICIEMBR" + "E")
  if (u2.length === 1) {
    // Never merge Spanish "X" (= "por", e.g. "PERDIO X COD 03")
    if (u2 === "X") return false;
    if (w1Impossible) return true;
    // Letters like N, S, R, L, D, T, Z are never standalone Spanish words
    if (!["Y", "O", "A", "E", "U", "X"].includes(u2) && u1.length >= 3) return true;
    return false;
  }

  if (PROTECTED_CONNECTORS.has(u2)) return false;

  // Rule 2: Impossible truncated Spanish stem followed by short alphabetic continuation (<= 5 chars)
  // e.g. "DICIEMBR" + "E", "DEPARTAMENT" + "O"
  if (w1Impossible && u1.length >= 3 && u2.length <= 5) {
    return true;
  }

  // Rule 3: Common Spanish word-suffix fragment broken across narrow column lines
  // e.g. "VACACIO" + "NES", "REVI" + "STA", "MIERCOL" + "ES", "SITU" + "ACIÓ", "CASTRONUO" + "VO,"
  if (u1.length >= 3 && SPANISH_WRAP_SUFFIX_REGEX.test(u2)) {
    if ((u2 === "VO" || u2 === "VA") && u1.length < 5) return false;
    if (u2.length === 2 && /[AE]$/.test(u1) && !/(?:IÓ|Á|É|Í|Ó|Ú)$/.test(u1)) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Heals words broken across multiple lines inside narrow PDF table columns without hyphens
 * (e.g. "SITU ACIÓ N" -> "SITUACIÓN", "VACACIO NES" -> "VACACIONES", "DICIEMBR E" -> "DICIEMBRE",
 * "REVI STA" -> "REVISTA", "MIERCOL ES" -> "MIÉRCOLES") while preserving normal multi-word phrases.
 */
export function healNarrowColumnWrappedText(raw: string): string {
  const cleaned = cleanJoinedText(raw).replace(/([A-Za-zÁÉÍÓÚÑÜáéíóúñü])-\s+([A-Za-zÁÉÍÓÚÑÜáéíóúñü])/g, "$1$2");
  if (!cleaned.includes(" ")) return cleaned;

  let words = cleaned.split(" ");
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    const next: string[] = [];
    let i = 0;
    while (i < words.length) {
      if (i + 1 < words.length && shouldMergeNarrowCellTokens(words[i], words[i + 1])) {
        next.push(words[i] + words[i + 1]);
        i += 2;
        changed = true;
      } else {
        next.push(words[i]);
        i++;
      }
    }
    words = next;
    if (!changed) break;
  }

  return words
    .join(" ")
    // Restore standard Spanish accent when "MIERCOL" + "ES" merges cleanly
    .replace(/\bMIERCOLES\b/g, "MIÉRCOLES")
    .replace(/\bmiercoles\b/g, "miércoles")
    .replace(/\bMiercoles\b/g, "Miércoles");
}

/**
 * Prunes completely empty columns from a table matrix, heals narrow-column wrapped headers
 * and cell text, preserves proportional column widths from PDF grid bounds, and infers
 * per-column alignment (right-aligned for numeric/currency columns, left-aligned for text).
 */
export function normalizeTableMatrix(
  rows: string[][],
  rawColBounds?: number[]
): {
  rows: string[][];
  colAlignments: CellAlignment[];
  colWidthsRatio?: number[];
} {
  if (rows.length === 0) return { rows: [], colAlignments: [] };
  const maxCols = Math.max(...rows.map((r) => r.length));
  const padded = rows.map((r) => {
    const copy = r.map((c) => healNarrowColumnWrappedText(c));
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

  let colWidthsRatio: number[] | undefined;
  if (rawColBounds && rawColBounds.length === maxCols + 1 && keptColIndices.length > 0) {
    const rawWidths = keptColIndices.map((c) =>
      Math.max(12, rawColBounds[c + 1] - rawColBounds[c])
    );
    const totalW = rawWidths.reduce((a, b) => a + b, 0);
    if (totalW > 0) {
      colWidthsRatio = rawWidths.map((w) => w / totalW);
    }
  }

  return { rows: cleanedRows, colAlignments, colWidthsRatio };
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

const VALID_SHORT_WORDS = new Set([
  "a",
  "al",
  "de",
  "el",
  "en",
  "es",
  "la",
  "le",
  "lo",
  "no",
  "se",
  "si",
  "sí",
  "su",
  "un",
  "y",
  "e",
  "u",
  "o",
  "fh",
  "dh",
  "oz",
  "in",
  "hz",
  "kg",
]);

/**
 * Extracts ONLY clean, human-readable text in natural X/Y reading order from a complex
 * illustrated/diagram page so it can be placed below the high-resolution page image in
 * Word Editable mode — with NO drawing symbols, NO isolated callout markers, and NO
 * broken tables.
 */
export function reconstructCleanDiagramText(
  tokens: PdfToken[],
  pageWidth: number,
  pageHeight: number
): StructuredBlock[] {
  const withoutPageNums = filterStandalonePageNumbers(tokens, pageHeight);
  if (withoutPageNums.length === 0) return [];

  // 1. Filter out isolated drawing artifacts / single-letter callout badges (e.g. "1.", "2.", "3.", "o", "+", "©", "8", "b", "d")
  const cleanTokens = withoutPageNums.filter((tok) => {
    const t = tok.text.trim();
    if (!t) return false;
    // Strip pure punctuation / arrow / symbol artifacts
    if (/^[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ]+$/.test(t)) return false;
    // Strip standalone 1-2 char diagram step numbers/letters (e.g. "1.", "2.", "3.", "o", "8", "b", "d")
    if (/^\d{1,2}\.$/.test(t)) return false;
    if (t.length <= 2) {
      const lower = t.toLowerCase();
      // Keep only meaningful short labels/numbers if part of a row (e.g. "36", "20", "18", "10", "fH", "dH")
      if (/^[a-zA-Z]$/.test(t) && lower !== "y") return false;
      if (/^\d{1,2}$/.test(t) && tok.fontSize >= 14) return false; // Large decorative section numbers like "8", "7"
    }
    return true;
  });

  if (cleanTokens.length === 0) return [];

  // 2. Group tokens on the same horizontal baseline into local segments (split when horizontal gap is large,
  // preserving separate columns of captions under side-by-side illustrations!)
  const medFont = median(cleanTokens.map((t) => t.fontSize).filter((s) => s > 0));
  const sorted = [...cleanTokens].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > Math.max(3, medFont * 0.45)) return ya - yb;
    return a.x0 - b.x0;
  });

  interface LocalSegment {
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    fontSize: number;
    isBold: boolean;
    text: string;
  }

  const rowGroups: { yCenter: number; items: PdfToken[] }[] = [];
  for (const tok of sorted) {
    const yc = (tok.y0 + tok.y1) / 2;
    const tol = Math.max(3.5, Math.min(tok.fontSize, medFont) * 0.55);
    const match = rowGroups.find((rg) => Math.abs(rg.yCenter - yc) <= tol);
    if (match) {
      match.items.push(tok);
      match.yCenter =
        (match.yCenter * (match.items.length - 1) + yc) / match.items.length;
    } else {
      rowGroups.push({ yCenter: yc, items: [tok] });
    }
  }

  const segments: LocalSegment[] = [];
  for (const rg of rowGroups) {
    const items = rg.items.sort((a, b) => a.x0 - b.x0);
    let currText = "";
    let currX0 = items[0].x0;
    let currX1 = items[0].x1;
    let currY0 = items[0].y0;
    let currY1 = items[0].y1;
    let currFont = items[0].fontSize;
    let boldChars = 0;
    let totalChars = 0;

    const flush = () => {
      const cleaned = cleanJoinedText(currText);
      if (!cleaned) return;
      // Drop isolated meaningless fragments (< 3 letters that aren't valid short words or numbers)
      if (
        cleaned.length < 3 &&
        !/^\d+(?:[.,]\d+)?$/.test(cleaned) &&
        !VALID_SHORT_WORDS.has(cleaned.toLowerCase())
      ) {
        return;
      }
      segments.push({
        x0: currX0,
        x1: currX1,
        y0: currY0,
        y1: currY1,
        fontSize: currFont,
        isBold: totalChars > 0 && boldChars / totalChars >= 0.6,
        text: cleaned,
      });
    };

    for (const it of items) {
      const t = it.text.trim();
      if (!t) continue;
      if (!currText) {
        currText = t;
        currX0 = it.x0;
        currX1 = it.x1;
        currY0 = it.y0;
        currY1 = it.y1;
        currFont = it.fontSize;
        boldChars = it.isBold ? t.length : 0;
        totalChars = t.length;
        continue;
      }
      const gap = it.x0 - currX1;
      // Diagram captions sit in tight side-by-side columns; split on wider gaps OR when
      // a complete multi-word phrase is followed by another multi-word capitalized caption.
      const segSplitThreshold = Math.max(6.5, currFont * 1.15);
      const prevMultiWord = currText.includes(" ");
      const currMultiWord = t.includes(" ");
      const currStartsCap = /^[A-ZÁÉÍÓÚÑ0-9]/.test(t);
      const prevEndsContinuation = /[,+]$/.test(currText);
      const isSideBySideCaption =
        prevMultiWord &&
        currMultiWord &&
        currStartsCap &&
        (gap >= 3.5 || (prevEndsContinuation && gap >= -2));

      if (gap >= segSplitThreshold || isSideBySideCaption) {
        flush();
        currText = t;
        currX0 = it.x0;
        currX1 = it.x1;
        currY0 = it.y0;
        currY1 = it.y1;
        currFont = it.fontSize;
        boldChars = it.isBold ? t.length : 0;
        totalChars = t.length;
      } else {
        const needsSpace = gap > -1 && !/^[.,;:!?)]/.test(t);
        currText += needsSpace ? ` ${t}` : t;
        currX1 = Math.max(currX1, it.x1);
        currY0 = Math.min(currY0, it.y0);
        currY1 = Math.max(currY1, it.y1);
        currFont = Math.max(currFont, it.fontSize);
        if (it.isBold) boldChars += t.length;
        totalChars += t.length;
      }
    }
    flush();
  }

  // 3. Merge vertically stacked lines that belong to the SAME column caption / paragraph block
  segments.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const mergedBlocks: LocalSegment[] = [];

  for (const seg of segments) {
    let target: LocalSegment | null = null;
    let bestScore = Infinity;

    for (const blk of mergedBlocks) {
      const vertGap = seg.y0 - blk.y1;
      const maxVertGap = Math.max(6, Math.max(blk.fontSize, seg.fontSize) * 1.15);
      if (vertGap < -2 || vertGap > maxVertGap) continue;

      const similarFont = Math.abs(blk.fontSize - seg.fontSize) <= 1.8;
      if (!similarFont) continue;

      // Require aligned left edge OR strong horizontal overlap within the same column
      const sameLeft = Math.abs(blk.x0 - seg.x0) <= 14;
      const hOverlap =
        Math.min(blk.x1, seg.x1) - Math.max(blk.x0, seg.x0);
      const minW = Math.max(1, Math.min(blk.x1 - blk.x0, seg.x1 - seg.x0));
      const overlapsColumn = hOverlap / minW >= 0.45 && Math.abs(blk.x0 - seg.x0) <= 38;

      if (sameLeft || overlapsColumn) {
        const score = Math.abs(blk.x0 - seg.x0) + Math.max(0, vertGap) * 2;
        if (score < bestScore) {
          bestScore = score;
          target = blk;
        }
      }
    }

    if (target) {
      if (target.text.endsWith("-") && !target.text.endsWith(" -")) {
        target.text = cleanJoinedText(target.text.slice(0, -1) + seg.text);
      } else {
        target.text = cleanJoinedText(`${target.text} ${seg.text}`);
      }
      target.x0 = Math.min(target.x0, seg.x0);
      target.x1 = Math.max(target.x1, seg.x1);
      target.y1 = Math.max(target.y1, seg.y1);
    } else {
      mergedBlocks.push({ ...seg });
    }
  }

  // 4. Order blocks in clean reading bands (top-to-bottom bands, left-to-right within each band)
  const bands: LocalSegment[][] = [];
  for (const blk of mergedBlocks.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const lastBand = bands[bands.length - 1];
    if (lastBand && blk.y0 - lastBand[0].y0 <= 22) {
      lastBand.push(blk);
    } else {
      bands.push([blk]);
    }
  }

  const ordered = bands.flatMap((band) => band.sort((a, b) => a.x0 - b.x0));

  // 5. Convert into clean heading / paragraph blocks (NEVER emit tables on diagram pages!)
  const result: StructuredBlock[] = [];
  for (const blk of ordered) {
    const text = cleanJoinedText(blk.text);
    if (!text) continue;
    // Skip pure isolated single-number artifacts left over from graphics
    if (/^\d{1,3}$/.test(text)) continue;

    if (blk.fontSize >= medFont * 1.45 && text.length <= 90) {
      result.push({
        type: "heading",
        y0: blk.y0,
        level: blk.fontSize >= medFont * 1.8 ? 1 : 2,
        text,
      });
    } else {
      result.push({
        type: "paragraph",
        y0: blk.y0,
        text,
        isBold: blk.isBold,
        fontSizePt: Math.max(8.5, Math.min(11, blk.fontSize)),
      });
    }
  }

  return result;
}

