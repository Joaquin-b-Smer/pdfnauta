"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { loadPdfJsDocument } from "@/lib/pdf-client";
import { extractPageVectorGeometry } from "@/lib/pdf-to-excel/vector-lines";
import {
  classifyOcrImageRegion,
  detectRasterGridLinesInCanvas,
} from "@/lib/pdf-to-excel/page-regions";
import { reconstructTablesOnPage } from "@/lib/pdf-to-excel/table-reconstructor";
import type { PdfToken } from "@/lib/pdf-to-excel/types";
import {
  buildWordDocumentBlob,
  computePageMarginsPt,
} from "@/lib/pdf-to-word/docx-builder";
import {
  captureGraphicRegionsFromPage,
  inspectPageGraphicsAndOperators,
  renderFullPageForWord,
} from "@/lib/pdf-to-word/image-extractor";
import {
  buildPageComplexityMetrics,
  classifyDigitalPage,
  evaluateTableReliability,
} from "@/lib/pdf-to-word/page-classifier";
import {
  extractNativeTokensFromPage,
  normalizeTableMatrix,
  reconstructCleanDiagramText,
  reconstructTextBlocks,
} from "@/lib/pdf-to-word/text-layout";
import type {
  ConversionMode,
  ConversionProgress,
  DetectedGraphicBox,
  PageConversionDecision,
  PdfToWordResult,
  StructuredBlock,
  WordPageSectionData,
} from "@/lib/pdf-to-word/types";

export type {
  ConversionMode,
  ConversionProgress,
  PageConversionDecision,
  PdfToWordResult,
} from "@/lib/pdf-to-word/types";

const OCR_DPI = 200;
const MAX_OCR_CANVAS_SIDE_PX = 2500;
const MIN_TEXT_CHARS_FOR_NATIVE = 20;

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function renderPageToGrayscaleCanvas(
  page: PDFPageProxy
): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  const baseViewport = page.getViewport({ scale: 1 });
  const longestSide = Math.max(baseViewport.width, baseViewport.height, 1);
  const scale = Math.min(OCR_DPI / 72, MAX_OCR_CANVAS_SIDE_PX / longestSide);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("No se pudo inicializar el lienzo 2D para OCR.");
  }

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    let lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    lum = Math.min(255, Math.max(0, (lum - 128) * 1.2 + 128));
    data[i] = data[i + 1] = data[i + 2] = lum;
  }
  ctx.putImageData(imgData, 0, 0);

  return { canvas, scale };
}

interface TesseractWordLike {
  text?: string;
  confidence?: number;
  bbox?: { x0: number; y0: number; x1: number; y1: number };
}

interface TesseractDataLike {
  text?: string;
  words?: TesseractWordLike[];
  blocks?: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        words?: TesseractWordLike[];
      }>;
    }>;
  }> | null;
}

const OCR_VALID_SHORT_WORDS = new Set([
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
  "en",
  "to",
  "of",
  "in",
  "on",
  "at",
  "or",
  "by",
  "is",
  "it",
  "oz",
  "kg",
  "fh",
  "dh",
]);

function extractTokensFromOcrData(
  data: TesseractDataLike,
  scale: number
): PdfToken[] {
  const collected: TesseractWordLike[] = [];

  if (Array.isArray(data.blocks) && data.blocks.length > 0) {
    for (const block of data.blocks) {
      for (const para of block.paragraphs ?? []) {
        for (const line of para.lines ?? []) {
          for (const word of line.words ?? []) {
            collected.push(word);
          }
        }
      }
    }
  } else if (Array.isArray(data.words) && data.words.length > 0) {
    collected.push(...data.words);
  }

  const tokens: PdfToken[] = [];
  for (const w of collected) {
    const text = (w.text || "").trim();
    if (!text) continue;

    const conf = typeof w.confidence === "number" ? w.confidence : 75;
    // Strict OCR confidence filter: drop low-confidence hallucinations from drawings/icons
    if (conf < 45) continue;

    // Discard pure symbols / icon noise ("©", ">", ">>", "|", "_")
    if (/^[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ]+$/.test(text)) continue;

    // Discard stray short fragments (< 3 letters) unless they are valid short words, numbers, or list markers
    const alphaOnly = text.replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]/g, "");
    const isNumber = /^\d+(?:[.,:/-]\d+)*%?$/.test(text);
    const isListMarker = /^(?:\d+[.)]|[a-zA-Z][.)])$/.test(text);
    if (
      !isNumber &&
      !isListMarker &&
      alphaOnly.length < 3 &&
      !OCR_VALID_SHORT_WORDS.has(alphaOnly.toLowerCase())
    ) {
      continue;
    }

    // Discard mixed alphanumeric gibberish from drawing artifacts (e.g. "4g", "T6sin" at low-mid conf)
    if (conf < 72 && /[a-zA-Z]/.test(text) && /\d/.test(text) && text.length <= 6) {
      continue;
    }

    const bbox = w.bbox;
    if (!bbox) continue;
    const pxH = Math.max(8, bbox.y1 - bbox.y0);
    if (/^[|_—–-]+$/.test(text) && (pxH > 45 || bbox.x1 - bbox.x0 < 3)) {
      continue;
    }
    tokens.push({
      text,
      x0: bbox.x0 / scale,
      y0: bbox.y0 / scale,
      x1: bbox.x1 / scale,
      y1: bbox.y1 / scale,
      fontSize: Math.max(7, pxH / scale),
      isBold: false,
      source: "ocr",
      confidence: conf,
    });
  }

  return tokens;
}

/**
 * PDF to Word 2.0 — Intelligent Page-by-Page Layout Reconstruction Engine.
 *
 * Evaluates every page individually into Simple, Mixed, or Complex using real
 * geometric, graphic, and table-reliability indicators, supporting two user modes:
 * - "editable" : Maximizes editable text/tables while preserving images and using
 *                high-resolution full-page visuals ONLY when layout confidence is low.
 * - "fidelity" : Prioritizes 1:1 visual fidelity to the original PDF.
 */
export async function convertPdfToWordClientSide(
  file: File,
  options?: {
    mode?: ConversionMode;
    onProgress?: (progress: ConversionProgress) => void;
  }
): Promise<PdfToWordResult> {
  const onProgress = options?.onProgress;
  const mode: ConversionMode = options?.mode ?? "editable";
  // Internal defaults are always active (no confusing UI toggles):
  // images/diagrams are always preserved and OCR is strictly automatic (<= 20 chars only).
  const preserveImages = true;

  let wakeLock: { release: () => Promise<void> } | null = null;
  try {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock) {
      wakeLock = await nav.wakeLock.request("screen");
    }
  } catch {
    // Optional on unsupported browsers
  }

  onProgress?.({ percent: 2, message: "Analizando estructura del PDF..." });

  const pdfDoc = await loadPdfJsDocument(file);
  const totalPages = pdfDoc.numPages;

  let ocrWorker: Awaited<ReturnType<(typeof import("tesseract.js"))["createWorker"]>> | null =
    null;
  let activeOcrPage = 0;

  let ocrPages = 0;
  let textPages = 0;
  let tablesDetected = 0;
  let tablesAsImages = 0;
  let imagesEmbedded = 0;
  let diagramsEmbedded = 0;

  const editablePages: number[] = [];
  const visualPages: number[] = [];
  const pageDecisions: PageConversionDecision[] = [];
  const pageSections: WordPageSectionData[] = [];
  // Carries header row across consecutive pages when a multi-page table continues without repeating its header
  let lastTableHeader: { colCount: number; headerRow: string[] } | null = null;

  try {
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      const pageBasePercent = 5 + ((pageNum - 1) / totalPages) * 84;
      const pageSpanPercent = 84 / totalPages;

      onProgress?.({
        percent: Math.round(pageBasePercent),
        message: `Analizando complejidad de página ${pageNum} de ${totalPages}...`,
        page: pageNum,
        totalPages,
      });

      const page = await pdfDoc.getPage(pageNum);
      const native = await extractNativeTokensFromPage(page);
      const orientation =
        native.pageWidth > native.pageHeight * 1.05 ? "landscape" : "portrait";
      // CRITICAL RULE: Never run OCR on a page that already has > 20 embedded real characters,
      // even when "Forzar OCR" is checked — OCR on digital diagrams reads drawings as garbage text.
      const needsOcr = native.meaningfulChars <= MIN_TEXT_CHARS_FOR_NATIVE;

      let pageBlocks: StructuredBlock[] = [];
      let decision: PageConversionDecision;

      if (!needsOcr) {
        textPages++;

        // Step 1: Extract vector geometry + operator/graphic stats in parallel-ready passes
        const vectorGeometry = await extractPageVectorGeometry(page);
        const { opStats, graphics: detectedGraphics } =
          await inspectPageGraphicsAndOperators(page, vectorGeometry.gridRegions);

        // Step 2: Pre-reconstruct any vector tables and score their reliability
        const vectorTables =
          vectorGeometry.gridRegions.length > 0
            ? reconstructTablesOnPage({
                tokens: native.tokens,
                vectorGeometry,
                pageWidth: native.pageWidth,
                pageNumber: pageNum,
                isOcrPage: false,
                requireMultiColumn: true,
              }).filter((vt) => vt.method === "vector-grid")
            : [];

        const tableEvaluations: Array<{
          table: (typeof vectorTables)[number];
          region: (typeof vectorGeometry.gridRegions)[number] | undefined;
          reliable: boolean;
        }> = [];
        const usedRegionIndices = new Set<number>();

        for (const vt of vectorTables) {
          let matchIdx = vectorGeometry.gridRegions.findIndex(
            (r, idx) =>
              !usedRegionIndices.has(idx) &&
              Math.abs(r.colBounds[0] - (vt.rawDiagnostics.columnBounds[0] ?? -999)) <= 10
          );
          if (matchIdx === -1) {
            matchIdx = vectorGeometry.gridRegions.findIndex(
              (_, idx) => !usedRegionIndices.has(idx)
            );
          }
          const region = matchIdx >= 0 ? vectorGeometry.gridRegions[matchIdx] : undefined;
          if (matchIdx >= 0) usedRegionIndices.add(matchIdx);

          const reliability = region
            ? evaluateTableReliability({
                region,
                rows: vt.rows,
                rawImageBoxes: opStats.rawImageBoxes,
                vectorGraphicBoxes: opStats.vectorGraphicBoxes,
              })
            : {
                isRealTable: false,
                reliable: false,
                score: 0,
                reasons: ["Sin límites vectoriales claros"],
              };

          if (reliability.isRealTable) {
            tableEvaluations.push({
              table: vt,
              region,
              reliable: reliability.reliable,
            });
          }
        }

        const realTableRegions = tableEvaluations
          .map((te) => te.region)
          .filter((r): r is NonNullable<typeof r> => Boolean(r));
        const complexTableCount = tableEvaluations.filter((te) => !te.reliable).length;

        // Step 3: Build real metrics & run automatic confidence classifier
        const metrics = buildPageComplexityMetrics({
          pageNumber: pageNum,
          pageWidthPt: native.pageWidth,
          pageHeightPt: native.pageHeight,
          tokens: native.tokens,
          meaningfulChars: native.meaningfulChars,
          rotatedTextCount: native.rotatedTextCount,
          duplicateOverstrikeCount: native.duplicateOverstrikeCount,
          opStats,
          mergedGraphics: detectedGraphics,
          gridRegions: realTableRegions,
          complexTableCount,
        });

        decision = classifyDigitalPage(metrics, mode);

        // If user explicitly disabled image preservation in editable mode, keep editable reconstruction
        if (!preserveImages && mode === "editable" && decision.strategy === "visual-page") {
          decision = {
            ...decision,
            strategy: "editable-mixed",
            isEditable: true,
            reasons: [...decision.reasons, "Conservación de imágenes desactivada por el usuario"],
          };
        }

        if (decision.strategy === "visual-page") {
          onProgress?.({
            percent: Math.round(pageBasePercent + pageSpanPercent * 0.45),
            message: `Conservando página visual ${pageNum} de ${totalPages} en alta resolución...`,
            page: pageNum,
            totalPages,
            usingOcr: false,
          });

          const includeCleanTextBelow =
            mode === "editable" && native.meaningfulChars > MIN_TEXT_CHARS_FOR_NATIVE;
          const pageMargins = computePageMarginsPt(
            native.pageWidth,
            native.pageHeight,
            !includeCleanTextBelow
          );
          const printableW = native.pageWidth - pageMargins.left - pageMargins.right;
          const printableH = native.pageHeight - pageMargins.top - pageMargins.bottom;

          const fullGraphic = await renderFullPageForWord(
            page,
            printableW,
            printableH,
            true // Lossless PNG keeps text, arrows, and diagrams razor-sharp
          );
          if (fullGraphic) {
            pageBlocks.push({ type: "graphic", y0: 0, graphic: fullGraphic });
            diagramsEmbedded++;
          }

          // In Word Editable mode, complex diagram pages get:
          // 1) High-resolution full-page image preserving exact visual layout, PLUS
          // 2) Clean readable embedded text below in X/Y reading order (no drawing symbols, no broken tables).
          if (includeCleanTextBelow) {
            const cleanTextBlocks = reconstructCleanDiagramText(
              native.tokens,
              native.pageWidth,
              native.pageHeight
            );
            for (const tb of cleanTextBlocks) {
              pageBlocks.push({ ...tb, y0: native.pageHeight + tb.y0 });
            }
          }
          visualPages.push(pageNum);
        } else {
          onProgress?.({
            percent: Math.round(pageBasePercent + pageSpanPercent * 0.4),
            message: `Reconstruyendo texto editable y elementos (pág. ${pageNum} de ${totalPages})...`,
            page: pageNum,
            totalPages,
            usingOcr: false,
          });

          const editMargins = computePageMarginsPt(native.pageWidth, native.pageHeight, false);
          const printableW = native.pageWidth - editMargins.left - editMargins.right;
          const printableH = native.pageHeight - editMargins.top - editMargins.bottom;
          const consumedTokens = new Set<PdfToken>();
          const visualTableRegions: DetectedGraphicBox[] = [];

          // 3A. Insert reliable editable tables; turn unreliable graphical tables into crisp PNG regions
          for (const te of tableEvaluations) {
            const region = te.region;
            if (region) {
              for (const tok of native.tokens) {
                const cx = (tok.x0 + tok.x1) / 2;
                const cy = (tok.y0 + tok.y1) / 2;
                if (
                  cx >= region.x0 - 5 &&
                  cx <= region.x1 + 5 &&
                  cy >= region.y0 - 5 &&
                  cy <= region.y1 + 5
                ) {
                  consumedTokens.add(tok);
                }
              }
            }

            if (te.reliable) {
              const normalized = normalizeTableMatrix(te.table.rows, region?.colBounds);
              if (normalized.rows.length > 0 && (normalized.rows[0]?.length ?? 0) >= 2) {
                const colCount = normalized.rows[0].length;
                let finalRows = normalized.rows;
                let finalMerges = te.table.merges;
                let hasHeader = te.table.hasDetectedHeader;

                const firstRowWords = new Set(
                  finalRows[0].flatMap((c) => c.toUpperCase().split(/\s+/).filter(Boolean))
                );
                const prevHeaderWords = lastTableHeader
                  ? lastTableHeader.headerRow.flatMap((c) =>
                      c.toUpperCase().split(/\s+/).filter(Boolean)
                    )
                  : [];
                const sharedHeaderWords = prevHeaderWords.filter((w) =>
                  firstRowWords.has(w)
                ).length;
                const looksLikeRepeatedHeader =
                  prevHeaderWords.length > 0 &&
                  sharedHeaderWords / prevHeaderWords.length >= 0.45;
                const row0HasNumbers = finalRows[0].some((c) => /\d/.test(c));
                const prevHeaderHasNumbers = lastTableHeader
                  ? lastTableHeader.headerRow.some((c) => /\d/.test(c))
                  : false;
                const isContinuationDataRow =
                  Boolean(lastTableHeader) &&
                  lastTableHeader!.colCount === colCount &&
                  !looksLikeRepeatedHeader &&
                  (!hasHeader || (row0HasNumbers && !prevHeaderHasNumbers));

                if (isContinuationDataRow && lastTableHeader) {
                  // Continuation page of a multi-page table without repeated header: prepend previous header!
                  finalRows = [lastTableHeader.headerRow, ...finalRows];
                  finalMerges = finalMerges?.map((m) => ({
                    ...m,
                    startRow: m.startRow + 1,
                    endRow: m.endRow + 1,
                  }));
                  hasHeader = true;
                } else if (hasHeader) {
                  lastTableHeader = { colCount, headerRow: finalRows[0] };
                }

                pageBlocks.push({
                  type: "table",
                  y0: region?.y0 ?? 0,
                  rows: finalRows,
                  merges: finalMerges,
                  hasHeader,
                  colAlignments: normalized.colAlignments,
                  colWidthsRatio: normalized.colWidthsRatio,
                });
                tablesDetected++;
              }
            } else if (preserveImages && region) {
              visualTableRegions.push({
                kind: "table-visual",
                x0: Math.max(0, region.x0 - 4),
                y0: Math.max(0, region.y0 - 4),
                x1: Math.min(native.pageWidth, region.x1 + 4),
                y1: Math.min(native.pageHeight, region.y1 + 4),
                areaRatio:
                  ((region.x1 - region.x0) * (region.y1 - region.y0)) /
                  Math.max(1, native.pageWidth * native.pageHeight),
                memberCount: 1,
              });
            }
          }

          // 3B. Capture standalone images, vector logos/diagrams, and any visual-table crops
          if (preserveImages) {
            const validGraphics = detectedGraphics.filter((g) => {
              // Skip full-page decorative background underlays on text-rich pages
              if (g.kind === "image" && g.areaRatio >= 0.85 && native.meaningfulChars >= 120) {
                return false;
              }
              // Avoid duplicating graphics already covered by a visual-table region
              const insideVisualTable = visualTableRegions.some(
                (vt) =>
                  g.x0 >= vt.x0 - 4 &&
                  g.x1 <= vt.x1 + 4 &&
                  g.y0 >= vt.y0 - 4 &&
                  g.y1 <= vt.y1 + 4
              );
              return !insideVisualTable;
            });

            const allGraphicRegions = [...validGraphics, ...visualTableRegions];
            if (allGraphicRegions.length > 0) {
              const captured = await captureGraphicRegionsFromPage(
                page,
                allGraphicRegions,
                printableW,
                printableH
              );

              for (const cg of captured) {
                pageBlocks.push({ type: "graphic", y0: cg.y0, graphic: cg });
                if (cg.kind === "table-visual") {
                  tablesAsImages++;
                } else if (cg.kind === "diagram") {
                  diagramsEmbedded++;
                  // Avoid duplicating scattered text callouts strictly inside a captured vector diagram
                  for (const tok of native.tokens) {
                    const cx = (tok.x0 + tok.x1) / 2;
                    const cy = (tok.y0 + tok.y1) / 2;
                    if (cx >= cg.x0 && cx <= cg.x1 && cy >= cg.y0 && cy <= cg.y1) {
                      consumedTokens.add(tok);
                    }
                  }
                } else {
                  imagesEmbedded++;
                }
              }
            }
          }

          // 3C. Reconstruct remaining editable headings, multi-line lists, paragraphs & clean borderless tables
          const remainingTokens = native.tokens.filter((t) => !consumedTokens.has(t));
          const textBlocks = reconstructTextBlocks(
            remainingTokens,
            native.pageWidth,
            native.pageHeight,
            { allowBorderlessTables: detectedGraphics.length === 0 }
          );
          tablesDetected += textBlocks.filter((b) => b.type === "table").length;
          pageBlocks.push(...textBlocks);

          // Strict top-to-bottom reading order across all blocks
          pageBlocks.sort((a, b) => a.y0 - b.y0);
          editablePages.push(pageNum);
        }
      } else {
        // Scanned / image-only page
        ocrPages++;

        if (mode === "fidelity") {
          onProgress?.({
            percent: Math.round(pageBasePercent + pageSpanPercent * 0.45),
            message: `Conservando página escaneada ${pageNum} de ${totalPages} (Máxima fidelidad)...`,
            page: pageNum,
            totalPages,
            usingOcr: false,
          });

          const visMargins = computePageMarginsPt(native.pageWidth, native.pageHeight, true);
          const fullGraphic = await renderFullPageForWord(
            page,
            native.pageWidth - visMargins.left - visMargins.right,
            native.pageHeight - visMargins.top - visMargins.bottom,
            false
          );
          if (fullGraphic) {
            pageBlocks.push({ type: "graphic", y0: 0, graphic: fullGraphic });
            imagesEmbedded++;
          }
          visualPages.push(pageNum);
          decision = {
            pageNumber: pageNum,
            category: "complex",
            strategy: "visual-page",
            confidence: 0.35,
            isEditable: false,
            reasons: ["Página escaneada conservada como imagen en modo Máxima Fidelidad"],
            metrics: {
              pageNumber: pageNum,
              pageWidthPt: native.pageWidth,
              pageHeightPt: native.pageHeight,
              orientation,
              charCount: 0,
              tokenCount: 0,
              hasNativeText: false,
              rawImageCount: 1,
              mergedGraphicCount: 1,
              totalImageAreaRatio: 1,
              overlappingImagePairs: 0,
              sideBySideImagePairs: 0,
              curvePathCount: 0,
              diagonalPathCount: 0,
              hLineCount: 0,
              vLineCount: 0,
              rectCount: 0,
              textNearImageCount: 0,
              textNearImageRatio: 0,
              textInsideImageCount: 0,
              multiColumnBandRatio: 0,
              vectorTableCount: 0,
              complexTableCount: 0,
              rotatedTextCount: 0,
              duplicateOverstrikeCount: 0,
            },
          };
        } else {
          // Editable mode on scanned page: run OCR + graphic/illustration classifier
          activeOcrPage = pageNum;
          if (!ocrWorker) {
            onProgress?.({
              percent: Math.round(pageBasePercent + 1),
              message: `Cargando OCR en español (página ${pageNum} de ${totalPages})...`,
              page: pageNum,
              totalPages,
              usingOcr: true,
            });
            const Tesseract = await import("tesseract.js");
            try {
              ocrWorker = await Tesseract.createWorker("spa+eng", 1, {
                langPath: "https://tessdata.projectnaptha.com/4.0.0_fast",
                logger: (msg) => {
                  if (!activeOcrPage) return;
                  const pBase = 5 + ((activeOcrPage - 1) / totalPages) * 84;
                  const pSpan = 84 / totalPages;
                  if (msg.status === "recognizing text" && typeof msg.progress === "number") {
                    const pct = Math.min(
                      89,
                      Math.round(pBase + pSpan * (0.15 + msg.progress * 0.8))
                    );
                    onProgress?.({
                      percent: pct,
                      message: `Página ${activeOcrPage} de ${totalPages} con OCR...`,
                      page: activeOcrPage,
                      totalPages,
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
          }

          onProgress?.({
            percent: Math.round(pageBasePercent + pageSpanPercent * 0.12),
            message: `Página ${pageNum} de ${totalPages} con OCR...`,
            page: pageNum,
            totalPages,
            usingOcr: true,
          });

          const { canvas, scale } = await renderPageToGrayscaleCanvas(page);
          let ocrTokens: PdfToken[] = [];
          let ocrRawText = "";
          let rasterGrid = {
            hLines: [] as number[],
            vLines: [] as number[],
            hasStrongGrid: false,
          };

          try {
            rasterGrid = detectRasterGridLinesInCanvas(canvas);
            const result = await ocrWorker.recognize(canvas, {}, { blocks: true });
            let ocrData = result.data as unknown as TesseractDataLike;
            ocrTokens = extractTokensFromOcrData(ocrData, scale);
            ocrRawText = ocrData.text || "";

            if (ocrTokens.length < 8) {
              const Tesseract = await import("tesseract.js");
              await ocrWorker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
                preserve_interword_spaces: "1",
              });
              const sparseResult = await ocrWorker.recognize(canvas, {}, { blocks: true });
              const sparseData = sparseResult.data as unknown as TesseractDataLike;
              const sparseTokens = extractTokensFromOcrData(sparseData, scale);
              if (sparseTokens.length > ocrTokens.length) {
                ocrData = sparseData;
                ocrTokens = sparseTokens;
                ocrRawText = sparseData.text || "";
              }
              await ocrWorker.setParameters({
                tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
                preserve_interword_spaces: "1",
              });
            }
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }

          const ocrClassification = classifyOcrImageRegion({
            tokens: ocrTokens,
            regionBox: {
              x0: 0,
              y0: 0,
              x1: native.pageWidth,
              y1: native.pageHeight,
            },
            rasterGrid,
          });

          const avgConfidence =
            ocrTokens.length > 0
              ? ocrTokens.reduce((acc, t) => acc + (t.confidence ?? 70), 0) /
                ocrTokens.length /
                100
              : 0;

          const keepAsVisual =
            preserveImages &&
            (ocrClassification.kind === "diagram-illustration" ||
              ocrTokens.length < 8 ||
              avgConfidence < 0.45);

          if (keepAsVisual) {
            const visMargins = computePageMarginsPt(native.pageWidth, native.pageHeight, true);
            const fullGraphic = await renderFullPageForWord(
              page,
              native.pageWidth - visMargins.left - visMargins.right,
              native.pageHeight - visMargins.top - visMargins.bottom,
              ocrTokens.length >= 4
            );
            if (fullGraphic) {
              pageBlocks.push({ type: "graphic", y0: 0, graphic: fullGraphic });
              if (ocrTokens.length < 4) imagesEmbedded++;
              else diagramsEmbedded++;
            }
            visualPages.push(pageNum);
            decision = {
              pageNumber: pageNum,
              category: "complex",
              strategy: "visual-page",
              confidence: Number(avgConfidence.toFixed(2)),
              isEditable: false,
              reasons: [
                ocrClassification.kind === "diagram-illustration"
                  ? "Página escaneada detectada como ilustración/diagrama técnico"
                  : `Confianza OCR insuficiente (${Math.round(avgConfidence * 100)}%) — conservada visualmente`,
              ],
              metrics: {
                pageNumber: pageNum,
                pageWidthPt: native.pageWidth,
                pageHeightPt: native.pageHeight,
                orientation,
                charCount: ocrRawText.replace(/\s+/g, "").length,
                tokenCount: ocrTokens.length,
                hasNativeText: false,
                rawImageCount: 1,
                mergedGraphicCount: 1,
                totalImageAreaRatio: 1,
                overlappingImagePairs: 0,
                sideBySideImagePairs: 0,
                curvePathCount: 0,
                diagonalPathCount: 0,
                hLineCount: rasterGrid.hLines.length,
                vLineCount: rasterGrid.vLines.length,
                rectCount: 0,
                textNearImageCount: 0,
                textNearImageRatio: 0,
                textInsideImageCount: 0,
                multiColumnBandRatio: 0,
                vectorTableCount: 0,
                complexTableCount: 0,
                rotatedTextCount: 0,
                duplicateOverstrikeCount: 0,
              },
            };
          } else {
            if (ocrTokens.length > 0) {
              pageBlocks = reconstructTextBlocks(
                ocrTokens,
                native.pageWidth,
                native.pageHeight,
                { allowBorderlessTables: true }
              );
              tablesDetected += pageBlocks.filter((b) => b.type === "table").length;
            } else if (ocrRawText.trim().length > 0) {
              pageBlocks = ocrRawText
                .split(/\n+/)
                .map((line) => line.trim())
                .filter(Boolean)
                .map((text, idx) => ({ type: "paragraph" as const, y0: idx * 14, text }));
            }
            editablePages.push(pageNum);
            decision = {
              pageNumber: pageNum,
              category: "mixed",
              strategy: "ocr-editable",
              confidence: Number(avgConfidence.toFixed(2)),
              isEditable: true,
              reasons: [
                `Página escaneada convertida a texto editable con OCR (${Math.round(avgConfidence * 100)}% confianza)`,
              ],
              metrics: {
                pageNumber: pageNum,
                pageWidthPt: native.pageWidth,
                pageHeightPt: native.pageHeight,
                orientation,
                charCount: ocrRawText.replace(/\s+/g, "").length,
                tokenCount: ocrTokens.length,
                hasNativeText: false,
                rawImageCount: 1,
                mergedGraphicCount: 0,
                totalImageAreaRatio: 1,
                overlappingImagePairs: 0,
                sideBySideImagePairs: 0,
                curvePathCount: 0,
                diagonalPathCount: 0,
                hLineCount: rasterGrid.hLines.length,
                vLineCount: rasterGrid.vLines.length,
                rectCount: 0,
                textNearImageCount: 0,
                textNearImageRatio: 0,
                textInsideImageCount: 0,
                multiColumnBandRatio: 0,
                vectorTableCount: 0,
                complexTableCount: 0,
                rotatedTextCount: 0,
                duplicateOverstrikeCount: 0,
              },
            };
          }
        }
      }

      pageDecisions.push(decision);
      pageSections.push({
        pageNumber: pageNum,
        pageWidthPt: native.pageWidth,
        pageHeightPt: native.pageHeight,
        orientation,
        strategy: decision.strategy,
        blocks: pageBlocks,
      });

      onProgress?.({
        percent: Math.round(pageBasePercent + pageSpanPercent),
        message: `Página ${pageNum} de ${totalPages} lista...`,
        page: pageNum,
        totalPages,
        usingOcr: needsOcr && mode === "editable",
      });

      await yieldToMainThread();
    }

    onProgress?.({ percent: 93, message: "Armando documento Word (.docx)..." });

    const blob = await buildWordDocumentBlob(
      pageSections,
      mode === "fidelity" ? "Máxima fidelidad visual" : "Word editable inteligente"
    );

    onProgress?.({ percent: 100, message: "¡Word listo para descargar!" });

    return {
      blob,
      mode,
      pageCount: totalPages,
      editablePages,
      visualPages,
      ocrPages,
      textPages,
      tablesDetected,
      tablesAsImages,
      imagesEmbedded,
      diagramsEmbedded,
      pageDecisions,
    };
  } finally {
    activeOcrPage = 0;
    if (ocrWorker) {
      await ocrWorker.terminate().catch(() => {});
    }
    await pdfDoc.destroy().catch(() => {});
    if (wakeLock) {
      await wakeLock.release().catch(() => {});
    }
  }
}
