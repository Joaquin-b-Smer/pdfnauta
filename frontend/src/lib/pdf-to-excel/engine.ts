"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { loadPdfJsDocument } from "@/lib/pdf-client";
import { extractPageVectorGeometry } from "./vector-lines";
import {
  classifyOcrImageRegion,
  computeDigitalCoverageOfImage,
  detectRasterGridLinesInCanvas,
  isDigitalVectorDiagram,
} from "./page-regions";
import { deduplicateHybridTokens, isGarbledText } from "./deduplicator";
import {
  reconstructTablesOnPage,
  stitchMultiPageTables,
} from "./table-reconstructor";
import type {
  BoundingBox,
  ExtractedTable,
  ExtractionMethod,
  ExtractionProgress,
  PageAnalysisSummary,
  PageRegion,
  PdfDocumentType,
  PdfExcelExtractionResult,
  PdfToken,
  VectorGridRegion,
} from "./types";

const MIN_NATIVE_CHARS_FOR_DIGITAL = 18;
const OCR_DPI = 200;
const MAX_OCR_CANVAS_SIDE = 2400;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function extractDigitalTokens(
  page: PDFPageProxy
): Promise<{
  tokens: PdfToken[];
  cleanChars: number;
  pageWidth: number;
  pageHeight: number;
}> {
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();
  const tokens: PdfToken[] = [];
  let cleanChars = 0;

  for (const raw of textContent.items) {
    if (!("str" in raw)) continue;
    const str = raw.str;
    if (!str || str.trim().length === 0) continue;

    if (!isGarbledText(str)) {
      cleanChars += str.replace(/\s+/g, "").length;
    }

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
          tokens.push({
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

  return {
    tokens,
    cleanChars,
    pageWidth: viewport.width,
    pageHeight: viewport.height,
  };
}

/**
 * Renders a specific PDF bounding box region (or full page) onto a cropped
 * grayscale canvas at 200 DPI so OCR runs strictly on the region that needs it.
 */
async function renderRegionToGrayscaleCanvas(
  page: PDFPageProxy,
  regionBox: BoundingBox
): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  const baseVp = page.getViewport({ scale: 1 });
  const regionW = Math.max(1, regionBox.x1 - regionBox.x0);
  const regionH = Math.max(1, regionBox.y1 - regionBox.y0);
  const longestRegion = Math.max(regionW, regionH, 1);
  const scale = Math.min(OCR_DPI / 72, MAX_OCR_CANVAS_SIDE / longestRegion);

  const fullVp = page.getViewport({ scale });
  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = Math.max(1, Math.floor(fullVp.width));
  fullCanvas.height = Math.max(1, Math.floor(fullVp.height));

  const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
  if (!fullCtx) throw new Error("No se pudo inicializar el lienzo 2D para OCR.");

  fullCtx.fillStyle = "#FFFFFF";
  fullCtx.fillRect(0, 0, fullCanvas.width, fullCanvas.height);
  await page.render({ canvasContext: fullCtx, viewport: fullVp }).promise;

  // Crop to the exact image/region bounds
  const sx = Math.max(0, Math.floor(regionBox.x0 * scale));
  const sy = Math.max(0, Math.floor(regionBox.y0 * scale));
  const sw = Math.min(
    fullCanvas.width - sx,
    Math.max(1, Math.ceil(regionW * scale))
  );
  const sh = Math.min(
    fullCanvas.height - sy,
    Math.max(1, Math.ceil(regionH * scale))
  );

  const isFullPage =
    sx <= 2 &&
    sy <= 2 &&
    sw >= fullCanvas.width - 4 &&
    sh >= fullCanvas.height - 4;

  let targetCanvas: HTMLCanvasElement;
  if (isFullPage) {
    targetCanvas = fullCanvas;
  } else {
    targetCanvas = document.createElement("canvas");
    targetCanvas.width = sw;
    targetCanvas.height = sh;
    const tCtx = targetCanvas.getContext("2d", { willReadFrequently: true });
    if (!tCtx) {
      fullCanvas.width = 0;
      fullCanvas.height = 0;
      throw new Error("No se pudo recortar la región de imagen para OCR.");
    }
    tCtx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    fullCanvas.width = 0;
    fullCanvas.height = 0;
  }

  // Grayscale + gentle contrast boost
  const ctx = targetCanvas.getContext("2d", { willReadFrequently: true });
  if (ctx) {
    const imgData = ctx.getImageData(0, 0, targetCanvas.width, targetCanvas.height);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      lum = Math.min(255, Math.max(0, (lum - 128) * 1.2 + 128));
      d[i] = d[i + 1] = d[i + 2] = lum;
    }
    ctx.putImageData(imgData, 0, 0);
  }

  return { canvas: targetCanvas, scale };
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

/**
 * Extracts OCR tokens mapped back into exact PDF page point coordinates
 * (so they can be spatially deduplicated and unified seamlessly with PDF.js tokens).
 */
function extractOcrTokensInPageCoords(
  data: OcrDataLike,
  regionBox: BoundingBox,
  scale: number
): PdfToken[] {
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
    if (conf < 28 && /^[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑ$€%.,/-]+$/.test(text)) continue;

    const pxH = Math.max(6, w.bbox.y1 - w.bbox.y0);
    const pxW = Math.max(2, w.bbox.x1 - w.bbox.x0);
    if (/^[|_—–-]+$/.test(text) && (pxH > 40 || pxW < 3)) continue;

    const x0 = regionBox.x0 + w.bbox.x0 / scale;
    const y0 = regionBox.y0 + w.bbox.y0 / scale;
    const x1 = regionBox.x0 + w.bbox.x1 / scale;
    const y1 = regionBox.y0 + w.bbox.y1 / scale;

    tokens.push({
      text,
      x0,
      y0,
      x1,
      y1,
      fontSize: Math.max(6, pxH / scale),
      isBold: false,
      source: "ocr",
      confidence: conf,
    });
  }

  return tokens;
}

/**
 * Hybrid per-page & per-region PDF-to-Excel extraction engine:
 * - Maps digital text, vector table grids, embedded images, and diagrams per page
 * - Runs OCR strictly on image regions lacking clean digital text (never needlessly on digital text)
 * - Classifies diagrams/illustrations to avoid converting technical drawings & labels into tables
 * - Deduplicates overlapping digital + OCR layers spatially without deleting repeated valid cells
 * - Reconstructs multi-table & multi-page structures and validates confidence with real metrics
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

  onProgress?.({ percent: 3, stage: "Analizando estructura y regiones del PDF…" });
  const pdfDoc = await loadPdfJsDocument(file);
  const pageCount = pdfDoc.numPages;

  let ocrWorker: Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>> | null =
    null;
  let activeOcrPage = 0;
  let digitalPages = 0;
  let scannedPages = 0;
  let mixedPages = 0;
  let totalRegionsDetected = 0;
  let totalOcrRegionsProcessed = 0;
  let totalDiagramsSkipped = 0;
  let totalDuplicatesFiltered = 0;

  const pageSummaries: PageAnalysisSummary[] = [];
  const tablesByPage: ExtractedTable[][] = [];
  const warnings: string[] = [];

  const ensureOcrWorker = async (pageNum: number, basePct: number) => {
    if (ocrWorker) return ocrWorker;
    onProgress?.({
      percent: Math.round(basePct + 1),
      stage: `Cargando motor OCR local (página ${pageNum} de ${pageCount})…`,
      currentPage: pageNum,
      totalPages: pageCount,
      usingOcr: true,
    });

    const Tesseract = await import("tesseract.js");
    try {
      ocrWorker = await Tesseract.createWorker("spa+eng", 1, {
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
              stage: `Analizando imagen con OCR (página ${activeOcrPage} de ${pageCount})…`,
              currentPage: activeOcrPage,
              totalPages: pageCount,
              usingOcr: true,
            });
          }
        },
      });
    } catch {
      ocrWorker = await Tesseract.createWorker("spa", 1, {
        langPath: "https://tessdata.projectnaptha.com/4.0.0_fast",
      });
    }

    await ocrWorker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
      preserve_interword_spaces: "1",
    });
    return ocrWorker;
  };

  try {
    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      if (options?.signal?.aborted) {
        throw new Error("Extracción cancelada por el usuario.");
      }

      const basePct = 5 + ((pageNum - 1) / pageCount) * 85;
      const spanPct = 85 / pageCount;

      onProgress?.({
        percent: Math.round(basePct),
        stage: `Mapeando regiones de página ${pageNum} de ${pageCount}…`,
        currentPage: pageNum,
        totalPages: pageCount,
      });

      const page = await pdfDoc.getPage(pageNum);
      const digital = await extractDigitalTokens(page);
      const vectorGeometry = await extractPageVectorGeometry(page);

      const pageRegions: PageRegion[] = [];
      let pageOcrRegions = 0;
      let pageDiagramsSkipped = 0;
      let pageDuplicatesFiltered = 0;

      const hasDigitalText = digital.cleanChars >= MIN_NATIVE_CHARS_FOR_DIGITAL;
      const ocrTokensToMerge: PdfToken[] = [];
      const scannedGridRegions: Array<{
        region: VectorGridRegion;
        method: ExtractionMethod;
      }> = [];

      // Decide which regions require OCR:
      // 1) If forceOcr or page has no digital text -> inspect embedded images or full page
      // 2) If page HAS digital text AND embedded images -> inspect ONLY embedded images
      //    not already covered by clean digital text!
      const candidateOcrBoxes: BoundingBox[] = [];

      if (forceOcr || !hasDigitalText) {
        if (vectorGeometry.embeddedImages.length > 0) {
          candidateOcrBoxes.push(...vectorGeometry.embeddedImages);
        } else {
          candidateOcrBoxes.push({
            x0: 0,
            y0: 0,
            x1: digital.pageWidth,
            y1: digital.pageHeight,
          });
        }
      } else if (vectorGeometry.embeddedImages.length > 0) {
        for (const imgBox of vectorGeometry.embeddedImages) {
          const cov = computeDigitalCoverageOfImage(imgBox, digital.tokens);
          // Only OCR an embedded image if it is NOT already covered by clean digital text
          // AND is big enough to plausibly contain a table or meaningful text block
          const boxW = imgBox.x1 - imgBox.x0;
          const boxH = imgBox.y1 - imgBox.y0;
          if (cov.coverageRatio < 0.55 && cov.charCount < 35 && boxW >= 120 && boxH >= 75) {
            candidateOcrBoxes.push(imgBox);
          }
        }
      }

      // Run region-scoped OCR on candidate image regions
      if (candidateOcrBoxes.length > 0) {
        activeOcrPage = pageNum;
        const worker = await ensureOcrWorker(pageNum, basePct);

        for (let rIdx = 0; rIdx < candidateOcrBoxes.length; rIdx++) {
          const box = candidateOcrBoxes[rIdx];
          pageOcrRegions++;
          totalOcrRegionsProcessed++;

          const { canvas, scale } = await renderRegionToGrayscaleCanvas(page, box);
          try {
            const rasterGrid = detectRasterGridLinesInCanvas(canvas);
            let result = await worker.recognize(canvas, {}, { blocks: true });
            let regionTokens = extractOcrTokensInPageCoords(
              result.data as unknown as OcrDataLike,
              box,
              scale
            );

            // Retry with SPARSE_TEXT (PSM 11) if boxed borders hid cells in PSM 4
            if (regionTokens.length < 8) {
              const Tesseract = await import("tesseract.js");
              await worker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
                preserve_interword_spaces: "1",
              });
              const sparse = await worker.recognize(canvas, {}, { blocks: true });
              const sparseTokens = extractOcrTokensInPageCoords(
                sparse.data as unknown as OcrDataLike,
                box,
                scale
              );
              if (sparseTokens.length > regionTokens.length) {
                result = sparse;
                regionTokens = sparseTokens;
              }
              await worker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
                preserve_interword_spaces: "1",
              });
            }

            const classification = classifyOcrImageRegion({
              tokens: regionTokens,
              regionBox: box,
              rasterGrid,
            });

            pageRegions.push({
              id: `p${pageNum}-ocr-${rIdx}`,
              pageNumber: pageNum,
              ...box,
              kind: classification.kind,
              ocrApplied: true,
              tokenCount: regionTokens.length,
              reason: classification.reason,
            });

            if (classification.kind === "scanned-table") {
              ocrTokensToMerge.push(...regionTokens);

              // If strong raster cell lines were detected, build an exact grid region in PDF coordinates
              if (rasterGrid.hasStrongGrid) {
                const colBounds = rasterGrid.vLines.map((x) => box.x0 + x / scale);
                const rowBounds = rasterGrid.hLines.map((y) => box.y0 + y / scale);
                scannedGridRegions.push({
                  method: "ocr-grid",
                  region: {
                    x0: colBounds[0],
                    y0: rowBounds[0],
                    x1: colBounds[colBounds.length - 1],
                    y1: rowBounds[rowBounds.length - 1],
                    colBounds,
                    rowBounds,
                    hSegments: rowBounds.map((y) => ({
                      y,
                      x0: colBounds[0],
                      x1: colBounds[colBounds.length - 1],
                    })),
                    vSegments: colBounds.map((x) => ({
                      x,
                      y0: rowBounds[0],
                      y1: rowBounds[rowBounds.length - 1],
                    })),
                  },
                });
              }
            } else if (classification.kind === "diagram-illustration") {
              pageDiagramsSkipped++;
              totalDiagramsSkipped++;
            } else {
              // "image-text" (prose/bullets inside an image) — keep out of table reconstruction
              // unless mixed with adjacent digital table tokens
              if (hasDigitalText && regionTokens.length >= 6) {
                ocrTokensToMerge.push(...regionTokens);
              }
            }
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
        }
        activeOcrPage = 0;
      }

      // Spatial anti-duplication between digital PDF.js layer and OCR layer
      const dedup = deduplicateHybridTokens(digital.tokens, ocrTokensToMerge);
      pageDuplicatesFiltered = dedup.duplicatesFiltered;
      totalDuplicatesFiltered += dedup.duplicatesFiltered;

      // Classify page type
      if (hasDigitalText && pageOcrRegions > 0) {
        mixedPages++;
      } else if (hasDigitalText) {
        digitalPages++;
      } else {
        scannedPages++;
      }

      // Check if a digital page is predominantly a vector technical diagram
      const isVectorDiag =
        hasDigitalText &&
        vectorGeometry.gridRegions.length === 0 &&
        isDigitalVectorDiagram(
          dedup.mergedTokens,
          vectorGeometry.nonAxisPathCount,
          digital.pageWidth
        );

      let pageTables: ExtractedTable[] = [];

      if (isVectorDiag) {
        pageDiagramsSkipped++;
        totalDiagramsSkipped++;
        pageRegions.push({
          id: `p${pageNum}-vdiag`,
          pageNumber: pageNum,
          x0: 0,
          y0: 0,
          x1: digital.pageWidth,
          y1: digital.pageHeight,
          kind: "diagram-illustration",
          ocrApplied: false,
          tokenCount: dedup.mergedTokens.length,
          reason: "Diagrama vectorial con etiquetas aisladas (omitido).",
        });
      } else if (dedup.mergedTokens.length > 0) {
        onProgress?.({
          percent: Math.round(basePct + spanPct * 0.75),
          stage: `Reconstruyendo tablas de página ${pageNum} de ${pageCount}…`,
          currentPage: pageNum,
          totalPages: pageCount,
        });

        pageTables = reconstructTablesOnPage({
          tokens: dedup.mergedTokens,
          vectorGeometry,
          pageWidth: digital.pageWidth,
          pageNumber: pageNum,
          isOcrPage: !hasDigitalText,
          extraGridRegions: scannedGridRegions,
          // In multi-page mixed docs, require real multi-column tabular structure
          // so prose/diagram pages don't emit single-column garbage tables
          requireMultiColumn: pageCount > 1 || pageOcrRegions > 0,
          hybridDuplicatesFiltered: pageDuplicatesFiltered,
        });

        pageTables.forEach((tbl, tIdx) => {
          pageRegions.push({
            id: `p${pageNum}-tbl-${tIdx}`,
            pageNumber: pageNum,
            x0: 0,
            y0: 0,
            x1: digital.pageWidth,
            y1: digital.pageHeight,
            kind:
              tbl.method === "ocr" || tbl.method === "ocr-grid"
                ? "scanned-table"
                : "digital-table",
            ocrApplied: tbl.method === "ocr" || tbl.method === "ocr-grid" || tbl.method === "hybrid",
            tokenCount: tbl.rows.length * (tbl.rows[0]?.length ?? 0),
          });
        });

        if (pageTables.length === 0 && hasDigitalText) {
          pageRegions.push({
            id: `p${pageNum}-dtext`,
            pageNumber: pageNum,
            x0: 0,
            y0: 0,
            x1: digital.pageWidth,
            y1: digital.pageHeight,
            kind: "digital-text",
            ocrApplied: false,
            tokenCount: dedup.mergedTokens.length,
            reason: "Texto digital sin estructura de tabla.",
          });
        }
      }

      tablesByPage.push(pageTables);
      totalRegionsDetected += pageRegions.length;
      pageSummaries.push({
        pageNumber: pageNum,
        regions: pageRegions,
        ocrRegionsCount: pageOcrRegions,
        diagramsSkippedCount: pageDiagramsSkipped,
        duplicatesFilteredCount: pageDuplicatesFiltered,
      });

      await yieldToMainThread();
    }

    onProgress?.({
      percent: 93,
      stage: "Unificando tablas multipágina y validando calidad…",
    });

    const stitchedTables = stitchMultiPageTables(tablesByPage);

    const documentType: PdfDocumentType =
      mixedPages > 0 || (digitalPages > 0 && scannedPages > 0)
        ? "hybrid"
        : scannedPages > 0
          ? "scanned"
          : "digital";

    if (totalDiagramsSkipped > 0) {
      const diagPages = pageSummaries
        .filter((s) => s.diagramsSkippedCount > 0)
        .map((s) => s.pageNumber);
      warnings.push(
        `Se omitieron ${totalDiagramsSkipped} ilustración/es o diagrama/s (pág${diagPages.length === 1 ? "" : "s"}. ${diagPages.join(", ")}) para evitar convertir dibujos o etiquetas aisladas en filas de Excel.`
      );
    }

    if (totalDuplicatesFiltered > 0) {
      warnings.push(
        `Se eliminaron ${totalDuplicatesFiltered} textos duplicados entre la capa digital y el OCR conservando los valores reales de cada celda.`
      );
    }

    if (stitchedTables.length === 0) {
      warnings.push(
        "No se detectaron tablas estructuradas en este PDF (el documento parece contener solo texto corrido, ilustraciones o imágenes sin columnas tabulares)."
      );
    }

    const overallConfidence =
      stitchedTables.length > 0
        ? Math.round(
            stitchedTables.reduce((sum, tbl) => sum + tbl.quality.confidenceScore, 0) /
              stitchedTables.length
          )
        : 0;

    onProgress?.({ percent: 100, stage: "¡Análisis híbrido completado!" });

    return {
      documentType,
      pageCount,
      digitalPages,
      scannedPages,
      mixedPages,
      regionsDetected: totalRegionsDetected,
      ocrRegionsProcessed: totalOcrRegionsProcessed,
      diagramsSkipped: totalDiagramsSkipped,
      duplicatesFiltered: totalDuplicatesFiltered,
      pageSummaries,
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
