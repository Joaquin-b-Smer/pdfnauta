import type { PdfToken } from "./types";

/**
 * Detects garbled non-Unicode custom font encodings (e.g. `!"#$%&'(&)'*!%*!+&`)
 * where PDF.js cannot decode valid letters due to a missing ToUnicode CMap.
 */
export function isGarbledText(text: string): boolean {
  const clean = text.replace(/\s+/g, "");
  if (clean.length === 0) return false;
  if (clean.length < 3) {
    // Single/double valid punctuation like "$", "-", "No", "%" is NOT garbled
    return /^[!"#&'*+;<>?\\^`~]+$/.test(clean);
  }
  const alnum = (clean.match(/[a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ]/g) || []).length;
  const weirdPunct = (clean.match(/[!"#$%&'()*+;<=>?@[\\\]^_`{|}~]/g) || []).length;
  if (alnum === 0 && weirdPunct >= 3) return true;
  if (clean.length >= 6 && weirdPunct / clean.length >= 0.7 && alnum <= 1) return true;
  return false;
}

function normalizeForCompare(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (la === 0 || lb === 0) return 0;
  if (la > 64 || lb > 64) {
    // Fast containment check for long tokens
    return a.includes(b) || b.includes(a)
      ? Math.min(la, lb) / Math.max(la, lb)
      : 0;
  }

  const dp = new Uint16Array(lb + 1);
  for (let j = 0; j <= lb; j++) dp[j] = j;

  for (let i = 1; i <= la; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= lb; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  const dist = dp[lb];
  return 1 - dist / Math.max(la, lb);
}

function computeBoxOverlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number }
): { iou: number; containment: number; closeSpatial: boolean } {
  const interX = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const interY = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const interArea = interX * interY;

  const areaA = Math.max(1, (a.x1 - a.x0) * (a.y1 - a.y0));
  const areaB = Math.max(1, (b.x1 - b.x0) * (b.y1 - b.y0));
  const unionArea = areaA + areaB - interArea;
  const iou = unionArea > 0 ? interArea / unionArea : 0;
  const containment = interArea / Math.min(areaA, areaB);

  const ayc = (a.y0 + a.y1) / 2;
  const byc = (b.y0 + b.y1) / 2;
  const avgH = Math.max(8, ((a.y1 - a.y0) + (b.y1 - b.y0)) / 2);
  const yClose = Math.abs(ayc - byc) <= avgH * 0.85;
  const xTouch = Math.min(a.x1, b.x1) >= Math.max(a.x0, b.x0) - 6;

  return {
    iou,
    containment,
    closeSpatial: yClose && xTouch,
  };
}

export interface DeduplicationResult {
  mergedTokens: PdfToken[];
  duplicatesFiltered: number;
  garbledReplaced: number;
}

/**
 * Spatial & contextual anti-duplication between PDF.js digital tokens and
 * Tesseract.js OCR tokens on the same page.
 *
 * Rules:
 * - Never deletes legitimate identical values appearing at different coordinates
 *   (e.g., repeated quantities/units across table rows).
 * - Deduplicates ONLY when tokens overlap spatially AND match textually.
 * - Prioritizes clean digital text over OCR; replaces garbled digital encoding
 *   with clean OCR text when they occupy the same coordinates.
 */
export function deduplicateHybridTokens(
  digitalTokens: PdfToken[],
  ocrTokens: PdfToken[]
): DeduplicationResult {
  if (ocrTokens.length === 0) {
    return {
      mergedTokens: digitalTokens.filter((t) => !isGarbledText(t.text)),
      duplicatesFiltered: 0,
      garbledReplaced: 0,
    };
  }
  if (digitalTokens.length === 0) {
    return {
      mergedTokens: ocrTokens,
      duplicatesFiltered: 0,
      garbledReplaced: 0,
    };
  }

  const keptDigital: PdfToken[] = [];
  const garbledDigital: PdfToken[] = [];

  for (const dt of digitalTokens) {
    if (isGarbledText(dt.text)) {
      garbledDigital.push(dt);
    } else {
      keptDigital.push({ ...dt, source: "digital" });
    }
  }

  const keptOcr: PdfToken[] = [];
  let duplicatesFiltered = 0;
  let garbledReplaced = 0;

  for (const ot of ocrTokens) {
    const normOcr = normalizeForCompare(ot.text);
    let isDuplicate = false;

    for (const dt of keptDigital) {
      const spatial = computeBoxOverlap(ot, dt);
      if (spatial.iou < 0.15 && spatial.containment < 0.35 && !spatial.closeSpatial) {
        continue;
      }

      const normDig = normalizeForCompare(dt.text);
      if (!normOcr && !normDig) {
        isDuplicate = true;
        break;
      }

      // Strong spatial overlap -> check text similarity or containment
      const sim = levenshteinSimilarity(normOcr, normDig);
      const contained =
        normOcr.length >= 2 &&
        normDig.length >= 2 &&
        (normDig.includes(normOcr) || normOcr.includes(normDig));

      if (
        sim >= 0.65 ||
        (contained && (spatial.containment >= 0.4 || spatial.iou >= 0.2)) ||
        // Even if OCR misread 1-2 chars inside the exact same digital word box, prefer digital
        spatial.containment >= 0.72
      ) {
        isDuplicate = true;
        break;
      }
    }

    if (isDuplicate) {
      duplicatesFiltered++;
      continue;
    }

    // Check if this OCR token cleanly rescues a garbled digital token at the same coordinates
    if (garbledDigital.some((gt) => computeBoxOverlap(ot, gt).closeSpatial)) {
      garbledReplaced++;
    }

    keptOcr.push({ ...ot, source: "ocr" });
  }

  return {
    mergedTokens: [...keptDigital, ...keptOcr],
    duplicatesFiltered,
    garbledReplaced,
  };
}
