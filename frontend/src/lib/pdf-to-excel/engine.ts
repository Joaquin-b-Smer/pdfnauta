"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { loadPdfJsDocument } from "@/lib/pdf-client";
import { extractPageVectorGeometry } from "./vector-lines";
import {
  reconstructTablesOnPage,
  stitchMultiPageTables,
} from "./table-reconstructor";
import type {
  ExtractedTable,
  ExtractionProgress,
  PdfDocumentType,
  PdfExcelExtractionResult,
  PdfToken,
} from "./types";

const MIN_NATIVE_CHARS_FOR_DIGITAL = 18;
const OCR_DPI = 200;
const MAX_OCR_CANVAS_SIDE = 2400;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function extractDigitalTokens(
  page: PDFPageProxy
): Promise<{ tokens: PdfToken[]; pageWidth: number; meaningfulChars: number }> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const tokens: PdfToken[] = [];
  let meaningfulChars = 0;

  for (const raw of textContent.items) {
    if (!("str" in raw)) continue;
    const str = raw.str;
    if (!str || str.trim().length === 0) continue;

    meaningfulChars += str.replace(/\s+/g, "").length;
    const tr = raw.transform;
    const x = typeof tr?.[4] === "number" ? tr[4] : 0;
    const yBaseline = typeof tr?.[5] === "number" ? tr[5] : 0;
    const scaleFont =
      typeof tr?.[0] === "number" && typeof tr?.[1] === "number"
        ? Math.hypot(tr[0], tr[1])
        : 0;
    const fontSize =
      scaleFont > 0
        ? scaleFont
        : typeof raw.height === "number" && raw.height > 0
          ? raw.height
          : 10.5;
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

    // Split spans containing explicit tabs or 2+ spaces proportionally along X
    const parts = str.split(/(\t|\s{2,})/);
    if (parts.length <= 1) {
      tokens.push({
        text: str.trim(),
        x0: x,
        y0,
        x1: x + totalW,
        y1,
        fontSize,
        isBold,
      });
    } else {
      let charCursor = 0;
      const totalLen = Math.max(1, str.length);
      for (const part of parts) {
        const partLen = part.length;
        if (part.trim().length > 0) {
          const px0 = x + (charCursor / totalLen) * totalW;
          const px1 = x + ((charCursor + partLen) / totalLen) * totalW;
          tokens.push({
            text: part.trim(),
            x0: px0,
            y0,
            x1: px1,
            y1,
            fontSize,
            isBold,
          });
        }
        charCursor += partLen;
      }
    }
  }

  return { tokens, pageWidth: viewport.width, meaningfulChars };
}

async function renderPageForOcr(page: PDFPageProxy): Promise<HTMLCanvasElement> {
  const baseVp = page.getViewport({ scale: 1 });
  const longest = Math.max(baseVp.width, baseVp.height, 1);
  const scale = Math.min(OCR_DPI / 72, MAX_OCR_CANVAS_SIDE / longest);
  const vp = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No se pudo inicializar el lienzo 2D para OCR.");

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;

  // Grayscale + gentle contrast boost for scanned invoices & tables
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    lum = Math.min(255, Math.max(0, (lum - 128) * 1.2 + 128));
    d[i] = d[i + 1] = d[i + 2] = lum;
  }
  ctx.putImageData(imgData, 0, 0);

  return canvas;
}

interface OcrWordLike {
  text?: string;
  confidence?: number;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

interface OcrDataLike {
  words?: OcrWordLike[];
  blocks?: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        words?: OcrWordLike[];
      }>;
    }>;
  }> | null;
}

function extractOcrTokens(data: OcrDataLike): PdfToken[] {
  const words: OcrWordLike[] = [];
  if (Array.isArray(data.blocks) && data.blocks.length > 0) {
    for (const b of data.blocks) {
      for (const p of b.paragraphs ?? []) {
        for (const l of p.lines ?? []) {
          for (const w of l.words ?? []) words.push(w);
        }
      }
    }
  } else if (Array.isArray(data.words)) {
    words.push(...data.words);
  }

  const tokens: PdfToken[] = [];
  for (const w of words) {
    const text = (w.text || "").trim();
    if (!text || !w.bbox) continue;
    const conf = typeof w.confidence === "number" ? w.confidence : 70;
    if (conf < 25 && /^[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ$€%.,/-]+$/.test(text)) continue;

    const h = Math.max(8, w.bbox.y1 - w.bbox.y0);
    // Filter out vertical/horizontal border lines misread as "|" or "_"
    if (/^[|_—–-]+$/.test(text) && (h > 45 || w.bbox.x1 - w.bbox.x0 < 3)) {
      continue;
    }

    tokens.push({
      text,
      x0: w.bbox.x0,
      y0: w.bbox.y0,
      x1: w.bbox.x1,
      y1: w.bbox.y1,
      fontSize: h,
      isBold: false,
      confidence: conf,
    });
  }

  return tokens;
}

/**
 * Full intelligent PDF-to-Excel extraction pipeline:
 * - Automatically detects digital, scanned, or hybrid (mixed) PDFs page by page
 * - Never executes OCR on digital pages (unless forceOcr is enabled)
 * - Combines PDF vector grid lines + geometric column projection + Tesseract.js OCR
 * - Stitches multi-page tables and validates extraction quality with real metrics
 */
export async function extractTablesFromPdfAdvanced(
  file: File,
  options?: {
    forceOcr?: boolean;
    onProgress?: (progress: ExtractionProgress) => void;
    signal?: AbortSignal;
  }
): Promise<PdfExcelExtractionResult> {
  const startedAt = performance.now();
  const onProgress = options?.onProgress;
  const forceOcr = Boolean(options?.forceOcr);

  onProgress?.({ percent: 3, stage: "Analizando estructura del PDF…" });
  const pdfDoc = await loadPdfJsDocument(file);
  const pageCount = pdfDoc.numPages;

  let ocrWorker: Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>> | null =
    null;
  let activeOcrPage = 0;
  let digitalPages = 0;
  let scannedPages = 0;
  const tablesByPage: ExtractedTable[][] = [];
  const warnings: string[] = [];

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      if (options?.signal?.aborted) {
        throw new Error("Extracción cancelada por el usuario.");
      }

      const basePct = 5 + ((pageNum - 1) / pageCount) * 85;
      const spanPct = 85 / pageCount;

      onProgress?.({
        percent: Math.round(basePct),
        stage: `Analizando página ${pageNum} de ${pageCount}…`,
        currentPage: pageNum,
        totalPages: pageCount,
      });

      const page = await pdfDoc.getPage(pageNum);
      const digital = await extractDigitalTokens(page);
      const needsOcr =
        forceOcr || digital.meaningfulChars < MIN_NATIVE_CHARS_FOR_DIGITAL;

      if (!needsOcr) {
        digitalPages++;
        onProgress?.({
          percent: Math.round(basePct + spanPct * 0.45),
          stage: `Detectando tablas en página ${pageNum} de ${pageCount}…`,
          currentPage: pageNum,
          totalPages: pageCount,
          usingOcr: false,
        });

        const vectorGeometry = await extractPageVectorGeometry(page);
        const pageTables = reconstructTablesOnPage({
          tokens: digital.tokens,
          vectorGeometry,
          pageWidth: digital.pageWidth,
          pageNumber: pageNum,
          isOcrPage: false,
        });
        tablesByPage.push(pageTables);
      } else {
        scannedPages++;
        activeOcrPage = pageNum;

        if (!ocrWorker) {
          onProgress?.({
            percent: Math.round(basePct + 1),
            stage: `Cargando motor OCR en español (página ${pageNum} de ${pageCount})…`,
            currentPage: pageNum,
            totalPages: pageCount,
            usingOcr: true,
          });

          const Tesseract = await import("tesseract.js");
          ocrWorker = await Tesseract.createWorker("spa", 1, {
            langPath: "https://tessdata.projectnaptha.com/4.0.0_fast",
            logger: (msg) => {
              if (!activeOcrPage) return;
              const pBase = 5 + ((activeOcrPage - 1) / pageCount) * 85;
              const pSpan = 85 / pageCount;
              if (msg.status === "recognizing text" && typeof msg.progress === "number") {
                const pct = Math.min(
                  90,
                  Math.round(pBase + pSpan * (0.15 + msg.progress * 0.8))
                );
                onProgress?.({
                  percent: pct,
                  stage: `Reconociendo tabla con OCR (página ${activeOcrPage} de ${pageCount})…`,
                  currentPage: activeOcrPage,
                  totalPages: pageCount,
                  usingOcr: true,
                });
              }
            },
          });

          await ocrWorker.setParameters({
            tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
            preserve_interword_spaces: "1",
          });
        }

        const canvas = await renderPageForOcr(page);
        const canvasWidth = canvas.width;
        try {
          let result = await ocrWorker.recognize(canvas, {}, { blocks: true });
          let ocrTokens = extractOcrTokens(result.data as unknown as OcrDataLike);

          // Retry with SPARSE_TEXT (PSM 11) if heavy borders caused PSM 4 to miss cells
          if (ocrTokens.length < 8) {
            const Tesseract = await import("tesseract.js");
            await ocrWorker.setParameters({
              tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
              preserve_interword_spaces: "1",
            });
            const sparse = await ocrWorker.recognize(canvas, {}, { blocks: true });
            const sparseTokens = extractOcrTokens(sparse.data as unknown as OcrDataLike);
            if (sparseTokens.length > ocrTokens.length) {
              result = sparse;
              ocrTokens = sparseTokens;
            }
            await ocrWorker.setParameters({
              tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
              preserve_interword_spaces: "1",
            });
          }

          const pageTables = reconstructTablesOnPage({
            tokens: ocrTokens,
            vectorGeometry: { hSegments: [], vSegments: [], gridRegions: [] },
            pageWidth: canvasWidth,
            pageNumber: pageNum,
            isOcrPage: true,
          });
          tablesByPage.push(pageTables);
        } finally {
          // Release canvas memory immediately before moving to the next page
          canvas.width = 0;
          canvas.height = 0;
        }
      }

      // Yield briefly to keep UI animations and scroll completely responsive
      await yieldToMainThread();
    }

    onProgress?.({
      percent: 93,
      stage: "Unificando tablas multipágina y validando calidad…",
    });

    const stitchedTables = stitchMultiPageTables(tablesByPage);

    const documentType: PdfDocumentType =
      digitalPages > 0 && scannedPages > 0
        ? "hybrid"
        : scannedPages > 0
          ? "scanned"
          : "digital";

    if (stitchedTables.length === 0) {
      warnings.push(
        "No se pudieron identificar tablas ni contenido legible en este PDF. Si es una foto muy borrosa o con poca luz, probá con una imagen más nítida."
      );
    }

    const overallConfidence =
      stitchedTables.length > 0
        ? Math.round(
            stitchedTables.reduce((sum, tbl) => sum + tbl.quality.confidenceScore, 0) /
              stitchedTables.length
          )
        : 0;

    onProgress?.({ percent: 100, stage: "¡Extracción completada!" });

    return {
      documentType,
      pageCount,
      digitalPages,
      scannedPages,
      tables: stitchedTables,
      overallConfidence,
      warnings,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    activeOcrPage = 0;
    if (ocrWorker) {
      await ocrWorker.terminate().catch(() => {});
    }
    await pdfDoc.destroy().catch(() => {});
  }
}
