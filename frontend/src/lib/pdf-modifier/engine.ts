"use client";

import { PDFDocument, StandardFonts, rgb, type PDFFont } from "@cantoo/pdf-lib";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";

export type RgbColor = { r: number; g: number; b: number }; // 0..1

export type StandardFontKey =
  | "Helvetica"
  | "HelveticaBold"
  | "HelveticaOblique"
  | "HelveticaBoldOblique"
  | "TimesRoman"
  | "TimesRomanBold"
  | "TimesRomanItalic"
  | "TimesRomanBoldItalic"
  | "Courier"
  | "CourierBold"
  | "CourierOblique"
  | "CourierBoldOblique";

export interface DetectedFontMeta {
  originalName: string;
  cleanName: string;
  familyLabel: string;
  standardFont: StandardFontKey;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isApproximate: boolean;
  textColor: RgbColor;
  textColorHex: string;
  bgColor: RgbColor;
  bgColorHex: string;
}

export interface EditableWord {
  id: string;
  pageNumber: number; // 1-based
  lineIndex: number;
  text: string;
  pdfX: number;
  pdfBaselineY: number;
  pdfWidth: number;
  pdfHeight: number;
  // Normalized 0..1 viewport coordinates (top-left origin) for preview overlay
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  // Available horizontal width in PDF points before colliding with next text or right margin
  availableWidth: number;
  fontMeta: DetectedFontMeta;
}

export interface PageLineSpan {
  startChar: number;
  endChar: number;
  text: string;
  pdfX: number;
  pdfBaselineY: number;
  pdfWidth: number;
  pdfHeight: number;
  fontMeta: DetectedFontMeta;
}

export interface PageTextLine {
  pageNumber: number;
  lineIndex: number;
  fullText: string;
  pdfBaselineY: number;
  pdfRightLimit: number;
  spans: PageLineSpan[];
}

export interface ExtractedPageModel {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  words: EditableWord[];
  lines: PageTextLine[];
}

export interface TextReplacementTarget {
  pageNumber: number;
  matchedText: string;
  pdfX: number;
  pdfBaselineY: number;
  pdfWidth: number;
  pdfHeight: number;
  availableWidth: number;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  fontMeta: DetectedFontMeta;
}

export type ReplacementFitMode = "auto" | "shrink" | "two-lines";

export interface ModificationEntry {
  id: string;
  searchText: string;
  replaceText: string;
  scope: "single" | "page" | "all";
  fitMode: ReplacementFitMode;
  occurrences: TextReplacementTarget[];
  pagesAffected: number[];
  isApproximateFont: boolean;
  detectedFontLabel: string;
  createdAt: number;
}

export interface OverflowCheckResult {
  hasSevereOverflow: boolean;
  maxOverflowRatio: number;
  affectedCount: number;
  sampleOriginalWidth: number;
  sampleNewWidth: number;
  sampleAvailableWidth: number;
}

const STANDARD_FONT_ENUM: Record<StandardFontKey, StandardFonts> = {
  Helvetica: StandardFonts.Helvetica,
  HelveticaBold: StandardFonts.HelveticaBold,
  HelveticaOblique: StandardFonts.HelveticaOblique,
  HelveticaBoldOblique: StandardFonts.HelveticaBoldOblique,
  TimesRoman: StandardFonts.TimesRoman,
  TimesRomanBold: StandardFonts.TimesRomanBold,
  TimesRomanItalic: StandardFonts.TimesRomanItalic,
  TimesRomanBoldItalic: StandardFonts.TimesRomanBoldItalic,
  Courier: StandardFonts.Courier,
  CourierBold: StandardFonts.CourierBold,
  CourierOblique: StandardFonts.CourierOblique,
  CourierBoldOblique: StandardFonts.CourierBoldOblique,
};

const FONT_FAMILY_LABELS: Record<StandardFontKey, string> = {
  Helvetica: "Helvetica (Sans-serif)",
  HelveticaBold: "Helvetica Negrita",
  HelveticaOblique: "Helvetica Cursiva",
  HelveticaBoldOblique: "Helvetica Negrita Cursiva",
  TimesRoman: "Times Roman (Serif)",
  TimesRomanBold: "Times Roman Negrita",
  TimesRomanItalic: "Times Roman Cursiva",
  TimesRomanBoldItalic: "Times Roman Negrita Cursiva",
  Courier: "Courier (Monoespaciada)",
  CourierBold: "Courier Negrita",
  CourierOblique: "Courier Cursiva",
  CourierBoldOblique: "Courier Negrita Cursiva",
};

// Cached headless pdf-lib doc solely for exact font width measurement
let measureFontsPromise: Promise<Record<StandardFontKey, PDFFont>> | null = null;

async function getMeasureFonts(): Promise<Record<StandardFontKey, PDFFont>> {
  if (!measureFontsPromise) {
    measureFontsPromise = (async () => {
      const doc = await PDFDocument.create();
      const map = {} as Record<StandardFontKey, PDFFont>;
      for (const key of Object.keys(STANDARD_FONT_ENUM) as StandardFontKey[]) {
        map[key] = await doc.embedFont(STANDARD_FONT_ENUM[key]);
      }
      return map;
    })();
  }
  return measureFontsPromise;
}

export function rgbToHex(c: RgbColor): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${toByte(c.r)}${toByte(c.g)}${toByte(c.b)}`;
}

/**
 * Sanitizes characters not supported by PDF WinAnsi standard fonts so pdf-lib never throws.
 */
export function sanitizeForWinAnsi(input: string): string {
  return input
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[^\x20-\x7E\xA0-\xFF€]/g, (ch) => {
      // Preserve common Latin accents via NFC fallback or strip unsupported glyphs safely
      const nfd = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return /^[\x20-\x7E]+$/.test(nfd) ? nfd : "";
    });
}

function cleanPdfFontName(rawName: string): string {
  // Strip 6-letter subset prefix like "ABCDEE+Calibri-Bold"
  return rawName.replace(/^[A-Z]{6}\+/, "").trim();
}

function resolveStandardFont(
  rawFontName: string,
  cssFontFamily: string,
  objBold: boolean,
  objItalic: boolean
): {
  cleanName: string;
  standardFont: StandardFontKey;
  familyLabel: string;
  isBold: boolean;
  isItalic: boolean;
  isApproximate: boolean;
} {
  const cleanName = cleanPdfFontName(rawFontName || cssFontFamily || "Helvetica");
  const lower = `${cleanName} ${cssFontFamily || ""}`.toLowerCase();

  const isBold =
    objBold ||
    /\b(bold|black|heavy|semibold|demibold|demi|extrabold|mediu?m?bd)\b|[-_,](bd|b|bold|blk|heavy|sb|semibold)\b/i.test(
      cleanName
    );
  const isItalic =
    objItalic ||
    /\b(italic|oblique|slant)\b|[-_,](it|i|italic|obl|oblique)\b/i.test(cleanName);

  const isMono = /courier|consolas|monaco|menlo|mono|inconsolata|fira\s*code|dejavu.*mono/i.test(
    lower
  );
  const isSerif =
    !isMono &&
    /times|georgia|garamond|cambria|palatino|baskerville|book|century|serif|merriweather|playfair|pt\s*serif/i.test(
      lower
    ) &&
    !/sans/i.test(lower);

  let standardFont: StandardFontKey;
  if (isMono) {
    standardFont =
      isBold && isItalic
        ? "CourierBoldOblique"
        : isBold
          ? "CourierBold"
          : isItalic
            ? "CourierOblique"
            : "Courier";
  } else if (isSerif) {
    standardFont =
      isBold && isItalic
        ? "TimesRomanBoldItalic"
        : isBold
          ? "TimesRomanBold"
          : isItalic
            ? "TimesRomanItalic"
            : "TimesRoman";
  } else {
    standardFont =
      isBold && isItalic
        ? "HelveticaBoldOblique"
        : isBold
          ? "HelveticaBold"
          : isItalic
            ? "HelveticaOblique"
            : "Helvetica";
  }

  // Exact native match only for core standard families (Helvetica / Times / Courier)
  const coreLower = cleanName.toLowerCase();
  const isExactCore =
    /^(helvetica|times|timesnewroman|times-roman|courier)($|[-_,\s](bold|italic|oblique|roman|regular|normal|mt|ps|std|bolditalic|boldoblique)*$)/i.test(
      coreLower
    );

  return {
    cleanName: cleanName || FONT_FAMILY_LABELS[standardFont],
    standardFont,
    familyLabel: FONT_FAMILY_LABELS[standardFont],
    isBold,
    isItalic,
    isApproximate: !isExactCore,
  };
}

function parseRgbFromOpArgs(args: unknown): RgbColor | null {
  if (!args) return null;
  if (Array.isArray(args) && args.length === 1 && typeof args[0] === "string") {
    const hex = args[0].replace("#", "").trim();
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16) / 255,
        g: parseInt(hex.slice(2, 4), 16) / 255,
        b: parseInt(hex.slice(4, 6), 16) / 255,
      };
    }
  }
  const arr =
    args instanceof Uint8ClampedArray || args instanceof Uint8Array
      ? Array.from(args)
      : Array.isArray(args)
        ? args.length === 1 && (Array.isArray(args[0]) || args[0] instanceof Uint8ClampedArray)
          ? Array.from(args[0] as ArrayLike<number>)
          : args
        : null;

  if (arr && arr.length >= 3) {
    const rIn = Number(arr[0]);
    const gIn = Number(arr[1]);
    const bIn = Number(arr[2]);
    const div = rIn > 1 || gIn > 1 || bIn > 1 ? 255 : 1;
    return {
      r: Math.max(0, Math.min(1, rIn / div)),
      g: Math.max(0, Math.min(1, gIn / div)),
      b: Math.max(0, Math.min(1, bIn / div)),
    };
  }
  return null;
}

interface TextOpColorRecord {
  color: RgbColor;
  textHint: string;
}

/**
 * Inspects PDF.js operator list to capture the exact active fill color for each text drawing op.
 */
async function extractTextOpColors(page: PDFPageProxy): Promise<TextOpColorRecord[]> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const records: TextOpColorRecord[] = [];

  try {
    const opList = await page.getOperatorList();
    let currentColor: RgbColor = { r: 0, g: 0, b: 0 };
    const stack: RgbColor[] = [];
    const maxOps = Math.min(opList.fnArray.length, 80_000);

    for (let i = 0; i < maxOps; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
        stack.push({ ...currentColor });
      } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) {
        currentColor = stack.pop() || { r: 0, g: 0, b: 0 };
      } else if (fn === OPS.setFillRGBColor) {
        const parsed = parseRgbFromOpArgs(args);
        if (parsed) currentColor = parsed;
      } else if (fn === OPS.setFillGray && Array.isArray(args) && args.length >= 1) {
        const gRaw = Number(args[0]);
        const g = Math.max(0, Math.min(1, gRaw > 1 ? gRaw / 255 : gRaw));
        currentColor = { r: g, g, b: g };
      } else if (fn === OPS.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
        const c = Number(args[0]);
        const m = Number(args[1]);
        const y = Number(args[2]);
        const k = Number(args[3]);
        currentColor = {
          r: Math.max(0, Math.min(1, (1 - c) * (1 - k))),
          g: Math.max(0, Math.min(1, (1 - m) * (1 - k))),
          b: Math.max(0, Math.min(1, (1 - y) * (1 - k))),
        };
      } else if (
        fn === OPS.showText ||
        fn === OPS.showSpacedText ||
        fn === OPS.nextLineShowText ||
        fn === OPS.nextLineSetSpacingShowText
      ) {
        let hint = "";
        const glyphs = Array.isArray(args) && Array.isArray(args[0]) ? args[0] : null;
        if (glyphs) {
          for (const g of glyphs) {
            if (g && typeof g === "object" && "unicode" in g && typeof g.unicode === "string") {
              hint += g.unicode;
            }
          }
        }
        records.push({
          color: { ...currentColor },
          textHint: hint.trim(),
        });
      }
    }
  } catch {
    // Non-fatal fallback
  }
  return records;
}

/**
 * Samples the immediate exterior border of a word bounding box on the rendered page canvas
 * to detect the exact paper/shading background color behind the text.
 */
function sampleBackgroundColorFromImageData(
  imgData: ImageData,
  xPx: number,
  yPx: number,
  wPx: number,
  hPx: number
): RgbColor {
  const { width, height, data } = imgData;
  const samples: Array<[number, number, number]> = [];

  const pushPixel = (px: number, py: number) => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(px)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(py)));
    const idx = (cy * width + cx) * 4;
    samples.push([data[idx], data[idx + 1], data[idx + 2]]);
  };

  const pad = 2;
  const topY = yPx - pad;
  const botY = yPx + hPx + pad;
  const leftX = xPx - pad;
  const rightX = xPx + wPx + pad;

  const stepsX = Math.max(4, Math.min(14, Math.round(wPx / 6)));
  for (let i = 0; i <= stepsX; i++) {
    const sx = xPx + (wPx * i) / stepsX;
    pushPixel(sx, topY);
    pushPixel(sx, botY);
  }
  pushPixel(leftX, yPx + hPx * 0.3);
  pushPixel(leftX, yPx + hPx * 0.7);
  pushPixel(rightX, yPx + hPx * 0.3);
  pushPixel(rightX, yPx + hPx * 0.7);

  if (samples.length === 0) return { r: 1, g: 1, b: 1 };

  // Bucket into quantized bins (step 8) and take the dominant mode to ignore stray glyph pixels
  const buckets = new Map<string, { count: number; sr: number; sg: number; sb: number }>();
  for (const [r, g, b] of samples) {
    const key = `${Math.round(r / 8)}-${Math.round(g / 8)}-${Math.round(b / 8)}`;
    const curr = buckets.get(key);
    if (curr) {
      curr.count++;
      curr.sr += r;
      curr.sg += g;
      curr.sb += b;
    } else {
      buckets.set(key, { count: 1, sr: r, sg: g, sb: b });
    }
  }

  let best = { count: 0, sr: 255, sg: 255, sb: 255 };
  for (const b of buckets.values()) {
    if (b.count > best.count) best = b;
  }

  return {
    r: best.sr / best.count / 255,
    g: best.sg / best.count / 255,
    b: best.sb / best.count / 255,
  };
}

/**
 * Fallback ink sampler when operator color couldn't be matched directly.
 */
function sampleInkColorFromImageData(
  imgData: ImageData,
  xPx: number,
  yPx: number,
  wPx: number,
  hPx: number,
  bg: RgbColor
): RgbColor | null {
  const { width, height, data } = imgData;
  const bgR = bg.r * 255;
  const bgG = bg.g * 255;
  const bgB = bg.b * 255;

  const x0 = Math.max(0, Math.floor(xPx));
  const y0 = Math.max(0, Math.floor(yPx));
  const x1 = Math.min(width - 1, Math.ceil(xPx + wPx));
  const y1 = Math.min(height - 1, Math.ceil(yPx + hPx));

  let maxDist = 0;
  let bestR = 0;
  let bestG = 0;
  let bestB = 0;

  for (let py = y0; py <= y1; py++) {
    for (let px = x0; px <= x1; px++) {
      const idx = (py * width + px) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (dist > maxDist) {
        maxDist = dist;
        bestR = r;
        bestG = g;
        bestB = b;
      }
    }
  }

  if (maxDist < 38) return null;
  return { r: bestR / 255, g: bestG / 255, b: bestB / 255 };
}

/**
 * Measures proportional relative character widths using an offscreen 2D canvas
 * so substrings inside a multi-word PDF TextItem get accurate sub-pixel X/width coordinates.
 */
let measureCanvasCtx: CanvasRenderingContext2D | null = null;
function measureCssTextRatio(
  fullStr: string,
  subStart: number,
  subEnd: number,
  fontMeta: Pick<DetectedFontMeta, "isBold" | "isItalic" | "standardFont">
): { startRatio: number; widthRatio: number } {
  const len = Math.max(1, fullStr.length);
  if (typeof document === "undefined") {
    return {
      startRatio: subStart / len,
      widthRatio: Math.max(1, subEnd - subStart) / len,
    };
  }
  if (!measureCanvasCtx) {
    const c = document.createElement("canvas");
    c.width = 16;
    c.height = 16;
    measureCanvasCtx = c.getContext("2d");
  }
  const ctx = measureCanvasCtx;
  if (!ctx) {
    return {
      startRatio: subStart / len,
      widthRatio: Math.max(1, subEnd - subStart) / len,
    };
  }

  const family = fontMeta.standardFont.startsWith("Courier")
    ? "monospace"
    : fontMeta.standardFont.startsWith("Times")
      ? "serif"
      : "sans-serif";
  ctx.font = `${fontMeta.isItalic ? "italic " : ""}${fontMeta.isBold ? "700 " : "400 "}20px ${family}`;

  const totalW = ctx.measureText(fullStr).width;
  if (totalW <= 0) {
    return {
      startRatio: subStart / len,
      widthRatio: Math.max(1, subEnd - subStart) / len,
    };
  }
  const preW = ctx.measureText(fullStr.slice(0, subStart)).width;
  const subW = ctx.measureText(fullStr.slice(subStart, subEnd)).width;
  return {
    startRatio: Math.max(0, Math.min(1, preW / totalW)),
    widthRatio: Math.max(0.01, Math.min(1, subW / totalW)),
  };
}

/**
 * Extracts editable words, lines, real font descriptors, text colors, and background colors
 * for a single PDF page.
 */
export async function extractPageEditableModel(
  pdfDoc: PDFDocumentProxy,
  pageNumber: number
): Promise<ExtractedPageModel> {
  const pdfjs = await getPdfJs();
  const page = await pdfDoc.getPage(pageNumber);
  const vp1 = page.getViewport({ scale: 1 });
  const pageWidth = vp1.width;
  const pageHeight = vp1.height;

  // Render an offscreen 1.25x canvas for exact background & fallback ink color sampling
  const sampleScale = 1.25;
  const vpSample = page.getViewport({ scale: sampleScale });
  let sampleImgData: ImageData | null = null;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(vpSample.width));
    canvas.height = Math.max(1, Math.floor(vpSample.height));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vpSample }).promise;
      sampleImgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    }
    canvas.width = 0;
    canvas.height = 0;
  }

  // Extract operator colors (also ensures page.commonObjs is populated with real font descriptors)
  const opColors = await extractTextOpColors(page);
  const textContent = await page.getTextContent();

  interface RawSpan {
    text: string;
    pdfX: number;
    pdfBaselineY: number;
    pdfWidth: number;
    pdfHeight: number;
    vpX: number;
    vpTopY: number;
    fontMeta: DetectedFontMeta;
  }

  const rawSpans: RawSpan[] = [];
  let opCursor = 0;

  for (const rawItem of textContent.items) {
    if (!("str" in rawItem)) continue;
    const item = rawItem as {
      str: string;
      transform: number[];
      width: number;
      height: number;
      fontName: string;
    };
    const str = item.str;
    if (!str || !str.trim()) continue;

    // Resolve real font metadata from PDF.js commonObjs
    let realFontName = item.fontName || "";
    let objBold = false;
    let objItalic = false;
    try {
      const fontObj = page.commonObjs.get(item.fontName) as
        | { name?: string; bold?: boolean; italic?: boolean; black?: boolean }
        | undefined;
      if (fontObj) {
        if (typeof fontObj.name === "string" && fontObj.name) {
          realFontName = fontObj.name;
        }
        objBold = Boolean(fontObj.bold || fontObj.black);
        objItalic = Boolean(fontObj.italic);
      }
    } catch {
      // Fallback to textContent.styles
    }

    const cssFamily =
      (textContent.styles as Record<string, { fontFamily?: string }>)[item.fontName]
        ?.fontFamily || "";

    const resolvedFont = resolveStandardFont(realFontName, cssFamily, objBold, objItalic);

    const tx = pdfjs.Util.transform(vp1.transform, item.transform);
    const fontSize = Math.max(
      5,
      Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || item.height || 11
    );
    const pdfX = item.transform[4];
    const pdfBaselineY = item.transform[5];
    const pdfWidth = Math.max(
      2,
      item.width > 0 ? item.width : fontSize * str.length * 0.52
    );
    const pdfHeight = fontSize * 1.15;

    const vpX = tx[4];
    const vpBaselineY = tx[5];
    const vpTopY = Math.max(0, vpBaselineY - fontSize * 0.86);

    // Match text color from opList sequence (preferring matching textHint within a small window)
    let textColor: RgbColor | null = null;
    const trimmed = str.trim();
    const searchLimit = Math.min(opColors.length, opCursor + 8);
    for (let k = opCursor; k < searchLimit; k++) {
      const hint = opColors[k].textHint;
      if (
        hint &&
        (hint === trimmed ||
          hint.includes(trimmed) ||
          trimmed.includes(hint))
      ) {
        textColor = opColors[k].color;
        opCursor = k + 1;
        break;
      }
    }
    if (!textColor && opCursor < opColors.length) {
      textColor = opColors[opCursor].color;
      opCursor++;
    }

    let bgColor: RgbColor = { r: 1, g: 1, b: 1 };
    if (sampleImgData) {
      bgColor = sampleBackgroundColorFromImageData(
        sampleImgData,
        vpX * sampleScale,
        vpTopY * sampleScale,
        pdfWidth * sampleScale,
        pdfHeight * sampleScale
      );
      if (!textColor) {
        textColor = sampleInkColorFromImageData(
          sampleImgData,
          vpX * sampleScale,
          vpTopY * sampleScale,
          pdfWidth * sampleScale,
          pdfHeight * sampleScale,
          bgColor
        );
      }
    }
    if (!textColor) {
      textColor = { r: 0.08, g: 0.08, b: 0.08 };
    }

    rawSpans.push({
      text: str,
      pdfX,
      pdfBaselineY,
      pdfWidth,
      pdfHeight,
      vpX,
      vpTopY,
      fontMeta: {
        originalName: realFontName || resolvedFont.cleanName,
        cleanName: resolvedFont.cleanName,
        familyLabel: resolvedFont.familyLabel,
        standardFont: resolvedFont.standardFont,
        fontSize: Number(fontSize.toFixed(2)),
        isBold: resolvedFont.isBold,
        isItalic: resolvedFont.isItalic,
        isApproximate: resolvedFont.isApproximate,
        textColor,
        textColorHex: rgbToHex(textColor),
        bgColor,
        bgColorHex: rgbToHex(bgColor),
      },
    });
  }

  // Group spans into horizontal visual lines (sorted top-to-bottom, left-to-right)
  const lineBuckets: RawSpan[][] = [];
  const sortedSpans = [...rawSpans].sort(
    (a, b) => a.vpTopY - b.vpTopY || a.pdfX - b.pdfX
  );

  for (const sp of sortedSpans) {
    const tol = Math.max(3, sp.fontMeta.fontSize * 0.42);
    const existing = lineBuckets.find(
      (b) => Math.abs(b[0].pdfBaselineY - sp.pdfBaselineY) <= tol
    );
    if (existing) {
      existing.push(sp);
    } else {
      lineBuckets.push([sp]);
    }
  }

  const lines: PageTextLine[] = [];
  const words: EditableWord[] = [];
  const rightMarginPt = Math.min(36, pageWidth * 0.06);

  lineBuckets.forEach((bucket, lineIndex) => {
    bucket.sort((a, b) => a.pdfX - b.pdfX);
    let fullText = "";
    const lineSpans: PageLineSpan[] = [];

    for (let i = 0; i < bucket.length; i++) {
      const sp = bucket[i];
      if (i > 0) {
        const prev = bucket[i - 1];
        const gap = sp.pdfX - (prev.pdfX + prev.pdfWidth);
        const spaceThresh = Math.max(1.2, Math.min(prev.fontMeta.fontSize, sp.fontMeta.fontSize) * 0.16);
        if (gap >= spaceThresh && !fullText.endsWith(" ") && !sp.text.startsWith(" ")) {
          fullText += " ";
        }
      }
      const startChar = fullText.length;
      fullText += sp.text;
      const endChar = fullText.length;

      lineSpans.push({
        startChar,
        endChar,
        text: sp.text,
        pdfX: sp.pdfX,
        pdfBaselineY: sp.pdfBaselineY,
        pdfWidth: sp.pdfWidth,
        pdfHeight: sp.pdfHeight,
        fontMeta: sp.fontMeta,
      });
    }

    const pdfRightLimit = Math.max(pageWidth - rightMarginPt, pageWidth * 0.88);
    lines.push({
      pageNumber,
      lineIndex,
      fullText,
      pdfBaselineY: bucket[0].pdfBaselineY,
      pdfRightLimit,
      spans: lineSpans,
    });

    // Split each span into individual clickable words with accurate X/width coordinates
    const lineWords: EditableWord[] = [];
    for (let si = 0; si < bucket.length; si++) {
      const sp = bucket[si];
      const tokenRegex = /\S+/g;
      let match: RegExpExecArray | null;
      while ((match = tokenRegex.exec(sp.text)) !== null) {
        const wText = match[0];
        const wStart = match.index;
        const wEnd = wStart + wText.length;
        const { startRatio, widthRatio } = measureCssTextRatio(
          sp.text,
          wStart,
          wEnd,
          sp.fontMeta
        );
        const wPdfX = sp.pdfX + sp.pdfWidth * startRatio;
        const wPdfWidth = Math.max(3, sp.pdfWidth * widthRatio);
        const wVpX = sp.vpX + sp.pdfWidth * startRatio;

        // Re-sample background for each individual word when possible (e.g. inside colored table cells)
        let wordFontMeta = sp.fontMeta;
        if (sampleImgData && sp.text.trim().length > wText.length + 2) {
          const wBg = sampleBackgroundColorFromImageData(
            sampleImgData,
            wVpX * sampleScale,
            sp.vpTopY * sampleScale,
            wPdfWidth * sampleScale,
            sp.pdfHeight * sampleScale
          );
          wordFontMeta = {
            ...sp.fontMeta,
            bgColor: wBg,
            bgColorHex: rgbToHex(wBg),
          };
        }

        lineWords.push({
          id: `p${pageNumber}-l${lineIndex}-w${lineWords.length}`,
          pageNumber,
          lineIndex,
          text: wText,
          pdfX: wPdfX,
          pdfBaselineY: sp.pdfBaselineY,
          pdfWidth: wPdfWidth,
          pdfHeight: sp.pdfHeight,
          xPct: Math.max(0, Math.min(1, wVpX / pageWidth)),
          yPct: Math.max(0, Math.min(1, sp.vpTopY / pageHeight)),
          wPct: Math.max(0.005, Math.min(1, wPdfWidth / pageWidth)),
          hPct: Math.max(0.008, Math.min(1, sp.pdfHeight / pageHeight)),
          availableWidth: wPdfWidth, // filled below once full line is assembled
          fontMeta: wordFontMeta,
        });
      }
    }

    // Compute real available horizontal width before colliding with the next word on the same line
    for (let wi = 0; wi < lineWords.length; wi++) {
      const curr = lineWords[wi];
      const next = lineWords[wi + 1];
      if (next) {
        const gapToNext = next.pdfX - curr.pdfX - 3.5;
        curr.availableWidth = Math.max(curr.pdfWidth, gapToNext);
      } else {
        const toRightEdge = pdfRightLimit - curr.pdfX;
        curr.availableWidth = Math.max(curr.pdfWidth, toRightEdge);
      }
      words.push(curr);
    }
  });

  return {
    pageNumber,
    pageWidth,
    pageHeight,
    words,
    lines,
  };
}

/**
 * Extracts editable models for every page of a loaded PDF document.
 */
export async function extractAllPagesEditableModel(
  pdfDoc: PDFDocumentProxy,
  onProgress?: (current: number, total: number) => void
): Promise<ExtractedPageModel[]> {
  const models: ExtractedPageModel[] = [];
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    onProgress?.(p, pdfDoc.numPages);
    const model = await extractPageEditableModel(pdfDoc, p);
    models.push(model);
  }
  return models;
}

/**
 * Converts a single clicked EditableWord into a TextReplacementTarget.
 */
export function wordToReplacementTarget(word: EditableWord): TextReplacementTarget {
  return {
    pageNumber: word.pageNumber,
    matchedText: word.text,
    pdfX: word.pdfX,
    pdfBaselineY: word.pdfBaselineY,
    pdfWidth: word.pdfWidth,
    pdfHeight: word.pdfHeight,
    availableWidth: word.availableWidth,
    xPct: word.xPct,
    yPct: word.yPct,
    wPct: word.wPct,
    hPct: word.hPct,
    fontMeta: word.fontMeta,
  };
}

/**
 * Finds all exact matches of `searchText` (single word or multi-word phrase)
 * either on a specific page or across the entire PDF.
 */
export function findTextMatchesInPages(
  pages: ExtractedPageModel[],
  searchText: string,
  options: {
    scope: "page" | "all";
    currentPage: number;
    caseSensitive?: boolean;
  }
): TextReplacementTarget[] {
  const query = searchText.trim();
  if (!query) return [];

  const targetPages =
    options.scope === "page"
      ? pages.filter((p) => p.pageNumber === options.currentPage)
      : pages;

  const qCompare = options.caseSensitive ? query : query.toLowerCase();
  const targets: TextReplacementTarget[] = [];

  for (const page of targetPages) {
    for (const line of page.lines) {
      const lineCompare = options.caseSensitive
        ? line.fullText
        : line.fullText.toLowerCase();

      let pos = 0;
      while (pos < lineCompare.length) {
        const foundIdx = lineCompare.indexOf(qCompare, pos);
        if (foundIdx === -1) break;
        const foundEnd = foundIdx + query.length;
        pos = foundEnd;

        // Locate start and end spans covering [foundIdx, foundEnd)
        const coveringSpans = line.spans.filter(
          (sp) => sp.endChar > foundIdx && sp.startChar < foundEnd
        );
        if (coveringSpans.length === 0) continue;

        const firstSpan = coveringSpans[0];
        const lastSpan = coveringSpans[coveringSpans.length - 1];

        const firstLocalStart = Math.max(0, foundIdx - firstSpan.startChar);
        const firstLocalEnd = Math.min(
          firstSpan.text.length,
          foundEnd - firstSpan.startChar
        );
        const firstRatio = measureCssTextRatio(
          firstSpan.text,
          firstLocalStart,
          firstLocalEnd,
          firstSpan.fontMeta
        );

        const matchX = firstSpan.pdfX + firstSpan.pdfWidth * firstRatio.startRatio;
        let matchEndX: number;

        if (firstSpan === lastSpan) {
          matchEndX = matchX + firstSpan.pdfWidth * firstRatio.widthRatio;
        } else {
          const lastLocalEnd = Math.min(
            lastSpan.text.length,
            foundEnd - lastSpan.startChar
          );
          const lastRatio = measureCssTextRatio(
            lastSpan.text,
            0,
            lastLocalEnd,
            lastSpan.fontMeta
          );
          matchEndX = lastSpan.pdfX + lastSpan.pdfWidth * lastRatio.widthRatio;
        }

        const matchWidth = Math.max(4, matchEndX - matchX);
        const fontMeta = firstSpan.fontMeta;

        // Calculate available width until next text in the same line (after foundEnd)
        let availableWidth = Math.max(matchWidth, line.pdfRightLimit - matchX);
        const remainderOnLine = line.fullText.slice(foundEnd);
        const nextNonSpaceOffset = remainderOnLine.search(/\S/);
        if (nextNonSpaceOffset !== -1) {
          const nextCharPos = foundEnd + nextNonSpaceOffset;
          const nextSpan = line.spans.find(
            (sp) => nextCharPos >= sp.startChar && nextCharPos < sp.endChar
          );
          if (nextSpan) {
            const nextLocalStart = nextCharPos - nextSpan.startChar;
            const nextRatio = measureCssTextRatio(
              nextSpan.text,
              nextLocalStart,
              Math.min(nextSpan.text.length, nextLocalStart + 1),
              nextSpan.fontMeta
            );
            const nextTextX = nextSpan.pdfX + nextSpan.pdfWidth * nextRatio.startRatio;
            availableWidth = Math.max(matchWidth, nextTextX - matchX - 3.5);
          }
        }

        const vpTopY = Math.max(
          0,
          page.pageHeight - firstSpan.pdfBaselineY - fontMeta.fontSize * 0.86
        );

        targets.push({
          pageNumber: page.pageNumber,
          matchedText: line.fullText.slice(foundIdx, foundEnd),
          pdfX: matchX,
          pdfBaselineY: firstSpan.pdfBaselineY,
          pdfWidth: matchWidth,
          pdfHeight: firstSpan.pdfHeight,
          availableWidth,
          xPct: Math.max(0, Math.min(1, matchX / page.pageWidth)),
          yPct: Math.max(0, Math.min(1, vpTopY / page.pageHeight)),
          wPct: Math.max(0.005, Math.min(1, matchWidth / page.pageWidth)),
          hPct: Math.max(0.008, Math.min(1, firstSpan.pdfHeight / page.pageHeight)),
          fontMeta,
        });
      }
    }
  }

  return targets;
}

/**
 * Checks if replacing `targets` with `replaceText` causes significant overflow
 * that could overlap neighboring text or break the PDF layout.
 */
export async function evaluateReplacementOverflow(
  targets: TextReplacementTarget[],
  replaceText: string
): Promise<OverflowCheckResult> {
  const safeText = sanitizeForWinAnsi(replaceText);
  if (!safeText || targets.length === 0) {
    return {
      hasSevereOverflow: false,
      maxOverflowRatio: 1,
      affectedCount: 0,
      sampleOriginalWidth: 0,
      sampleNewWidth: 0,
      sampleAvailableWidth: 0,
    };
  }

  const measureFonts = await getMeasureFonts();
  let maxOverflowRatio = 0;
  let affectedCount = 0;
  let sampleOriginalWidth = targets[0].pdfWidth;
  let sampleNewWidth = targets[0].pdfWidth;
  let sampleAvailableWidth = targets[0].availableWidth;

  for (const t of targets) {
    const font = measureFonts[t.fontMeta.standardFont] || measureFonts.Helvetica;
    const newWidth = font.widthOfTextAtSize(safeText, t.fontMeta.fontSize);
    const ratio = newWidth / Math.max(4, t.availableWidth);

    // Slight overflow (<= 1.32x or < 14pt excess) is gently auto-scaled so normal name/value
    // replacements flow cleanly without overlapping neighbors; much longer text triggers the warning modal!
    if (ratio > 1.32 && newWidth - t.availableWidth >= 14) {
      affectedCount++;
      if (ratio > maxOverflowRatio) {
        maxOverflowRatio = ratio;
        sampleOriginalWidth = t.pdfWidth;
        sampleNewWidth = newWidth;
        sampleAvailableWidth = t.availableWidth;
      }
    } else if (ratio > maxOverflowRatio) {
      maxOverflowRatio = ratio;
    }
  }

  return {
    hasSevereOverflow: affectedCount > 0,
    maxOverflowRatio: Number(maxOverflowRatio.toFixed(2)),
    affectedCount,
    sampleOriginalWidth: Math.round(sampleOriginalWidth),
    sampleNewWidth: Math.round(sampleNewWidth),
    sampleAvailableWidth: Math.round(sampleAvailableWidth),
  };
}

/**
 * Splits replacement text cleanly into 2 balanced lines for "two-lines" mode.
 */
export function splitIntoTwoBalancedLines(text: string): [string, string] {
  const clean = text.trim();
  if (clean.length <= 2) return [clean, ""];

  const mid = Math.floor(clean.length / 2);
  let bestSpace = -1;
  let bestDist = Infinity;
  for (let i = 1; i < clean.length - 1; i++) {
    if (clean[i] === " ") {
      const dist = Math.abs(i - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestSpace = i;
      }
    }
  }

  if (bestSpace !== -1) {
    return [clean.slice(0, bestSpace).trim(), clean.slice(bestSpace + 1).trim()];
  }

  // Single long word without spaces -> split with soft hyphen
  return [`${clean.slice(0, mid)}-`, clean.slice(mid)];
}

/**
 * Applies ALL active ModificationEntry items directly onto the original PDF bytes
 * using @cantoo/pdf-lib (never converting to Word). Preserves images, vectors,
 * fonts, pagination, and layout 100% intact.
 */
export async function applyModificationsToPdfBytes(
  originalBytes: Uint8Array,
  modifications: ModificationEntry[]
): Promise<Uint8Array> {
  if (modifications.length === 0) {
    return originalBytes.slice(0);
  }

  const pdfDoc = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
  });
  const pages = pdfDoc.getPages();

  // Lazily embed only the StandardFonts actually needed by the replacements
  const fontCache = new Map<StandardFontKey, PDFFont>();
  const getFont = async (key: StandardFontKey): Promise<PDFFont> => {
    const existing = fontCache.get(key);
    if (existing) return existing;
    const embedded = await pdfDoc.embedFont(STANDARD_FONT_ENUM[key]);
    fontCache.set(key, embedded);
    return embedded;
  };

  for (const mod of modifications) {
    const safeNewText = sanitizeForWinAnsi(mod.replaceText);

    for (const target of mod.occurrences) {
      const page = pages[target.pageNumber - 1];
      if (!page) continue;

      const font = await getFont(target.fontMeta.standardFont);
      const baseSize = target.fontMeta.fontSize;
      const bg = target.fontMeta.bgColor;
      const fg = target.fontMeta.textColor;
      const bgColor = rgb(bg.r, bg.g, bg.b);
      const fgColor = rgb(fg.r, fg.g, fg.b);

      if (mod.fitMode === "two-lines" && safeNewText.length > 0) {
        const [line1, line2] = splitIntoTwoBalancedLines(safeNewText);
        const w1 = font.widthOfTextAtSize(line1, baseSize);
        const w2 = line2 ? font.widthOfTextAtSize(line2, baseSize) : 0;
        const maxLineW = Math.max(w1, w2, 1);

        let drawSize = Math.max(5.5, baseSize * 0.88);
        const scaledMaxW = (maxLineW / baseSize) * drawSize;
        if (scaledMaxW > target.availableWidth) {
          drawSize = Math.max(
            5.5,
            drawSize * (target.availableWidth / scaledMaxW)
          );
        }

        const lineStep = drawSize * 1.12;
        const actualMaxW = Math.max(
          font.widthOfTextAtSize(line1, drawSize),
          line2 ? font.widthOfTextAtSize(line2, drawSize) : 0
        );
        const coverW = Math.max(target.pdfWidth, actualMaxW) + 2.4;
        const topBaseline = target.pdfBaselineY + lineStep * 0.32;
        const bottomBaseline = topBaseline - lineStep;

        const rectBottom = Math.min(
          target.pdfBaselineY - baseSize * 0.28,
          bottomBaseline - drawSize * 0.28
        );
        const rectTop = Math.max(
          target.pdfBaselineY + baseSize * 0.92,
          topBaseline + drawSize * 0.92
        );

        page.drawRectangle({
          x: Math.max(0, target.pdfX - 1.2),
          y: Math.max(0, rectBottom),
          width: coverW,
          height: Math.max(baseSize * 1.18, rectTop - rectBottom),
          color: bgColor,
        });

        page.drawText(line1, {
          x: target.pdfX,
          y: topBaseline,
          size: drawSize,
          font,
          color: fgColor,
        });
        if (line2) {
          page.drawText(line2, {
            x: target.pdfX,
            y: bottomBaseline,
            size: drawSize,
            font,
            color: fgColor,
          });
        }
      } else {
        // Single-line replacement ("auto" or "shrink")
        let drawSize = baseSize;
        if (safeNewText.length > 0) {
          const naturalW = font.widthOfTextAtSize(safeNewText, baseSize);
          if (naturalW > target.availableWidth) {
            drawSize = Math.max(
              5.5,
              baseSize * (target.availableWidth / naturalW)
            );
          }
        }

        const drawnW =
          safeNewText.length > 0
            ? font.widthOfTextAtSize(safeNewText, drawSize)
            : 0;
        const coverW = Math.max(target.pdfWidth, Math.min(drawnW, target.availableWidth)) + 2.4;

        page.drawRectangle({
          x: Math.max(0, target.pdfX - 1.2),
          y: Math.max(0, target.pdfBaselineY - baseSize * 0.28),
          width: coverW,
          height: baseSize * 1.2,
          color: bgColor,
        });

        if (safeNewText.length > 0) {
          page.drawText(safeNewText, {
            x: target.pdfX,
            y: target.pdfBaselineY,
            size: drawSize,
            font,
            color: fgColor,
          });
        }
      }
    }
  }

  return await pdfDoc.save();
}

/**
 * Formats a human-readable Spanish page list like "pág 1", "pág 1 y 2", or "pág 1, 2 y 4".
 */
export function formatPagesSummary(pages: number[]): string {
  const unique = Array.from(new Set(pages)).sort((a, b) => a - b);
  if (unique.length === 0) return "";
  if (unique.length === 1) return `pág ${unique[0]}`;
  if (unique.length === 2) return `pág ${unique[0]} y ${unique[1]}`;
  return `pág ${unique.slice(0, -1).join(", ")} y ${unique[unique.length - 1]}`;
}
