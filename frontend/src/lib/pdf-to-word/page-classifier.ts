"use client";

import type {
  BoundingBox,
  PdfToken,
  VectorGridRegion,
} from "@/lib/pdf-to-excel/types";
import type {
  ConversionMode,
  DetectedGraphicBox,
  PageComplexityCategory,
  PageComplexityMetrics,
  PageConversionDecision,
  PageOutputStrategy,
} from "@/lib/pdf-to-word/types";

export interface OperatorComplexityStats {
  rawImageBoxes: BoundingBox[];
  vectorGraphicBoxes: BoundingBox[];
  curvePathCount: number;
  diagonalPathCount: number;
  hLineCount: number;
  vLineCount: number;
  rectCount: number;
  coloredChartCount: number;
}

export interface TableReliabilityResult {
  /** False when the detected box is merely a decorative banner/page-frame, not a real table */
  isRealTable: boolean;
  reliable: boolean;
  score: number;
  reasons: string[];
}

function overlapArea(a: BoundingBox, b: BoundingBox): number {
  const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  return ix * iy;
}

function overlapRatio(inner: BoundingBox, outer: BoundingBox): number {
  const area = Math.max(1, (inner.x1 - inner.x0) * (inner.y1 - inner.y0));
  return overlapArea(inner, outer) / area;
}

/**
 * Evaluates whether a detected vector grid is a genuine table and whether it can be
 * reliably reconstructed as an editable Word table, or whether it contains embedded
 * photos/icons/symbols that must be preserved visually as a high-resolution image.
 */
export function evaluateTableReliability(params: {
  region: VectorGridRegion;
  rows: string[][];
  rawImageBoxes: BoundingBox[];
  vectorGraphicBoxes: BoundingBox[];
}): TableReliabilityResult {
  const { region, rows, rawImageBoxes, vectorGraphicBoxes } = params;
  const reasons: string[] = [];

  // Guard 1: Reject decorative header banners, callout boxes, and single page frames
  // that contain body paragraphs/bullets rather than genuine tabular rows & columns.
  const colCount = rows[0]?.length ?? 0;
  const multiCellRows = rows.filter(
    (r) => r.filter((c) => c.trim().length > 0).length >= 2
  ).length;
  const nonEmptyLengths = rows
    .flat()
    .map((c) => c.trim().length)
    .filter((len) => len > 0);
  const maxCellLen = nonEmptyLengths.length > 0 ? Math.max(...nonEmptyLengths) : 0;
  const avgCellLen =
    nonEmptyLengths.length > 0
      ? nonEmptyLengths.reduce((a, b) => a + b, 0) / nonEmptyLengths.length
      : 0;
  const hasRealGridLines =
    region.hSegments.length >= 3 ||
    region.vSegments.length >= 3 ||
    region.colBounds.length >= 4;

  // Allow genuine single-row multi-column header bands (e.g. final orphan header page with >= 4 cols)
  const isStandaloneMultiColHeader =
    rows.length === 1 && colCount >= 4 && multiCellRows === 1 && region.colBounds.length >= 5;

  if (
    (!isStandaloneMultiColHeader && (rows.length < 2 || multiCellRows < 2)) ||
    colCount < 2 ||
    !hasRealGridLines ||
    (maxCellLen > 280 && rows.length <= 4) ||
    avgCellLen > 140
  ) {
    return {
      isRealTable: false,
      reliable: false,
      score: 0,
      reasons: ["Marco o recuadro decorativo (no es una tabla de datos)"],
    };
  }

  let score = 1.0;

  const imagesInside = rawImageBoxes.filter(
    (img) => overlapRatio(img, region) >= 0.35
  ).length;
  if (imagesInside > 0) {
    score -= Math.min(0.75, 0.35 + imagesInside * 0.12);
    reasons.push(`Tabla con ${imagesInside} imagen(es) incrustada(s) en celdas`);
  }

  const curvesInside = vectorGraphicBoxes.filter(
    (vb) => overlapRatio(vb, region) >= 0.35
  ).length;
  if (curvesInside >= 8) {
    score -= Math.min(0.6, 0.25 + (curvesInside - 8) * 0.02);
    reasons.push(`Tabla con ${curvesInside} símbolos/trazos vectoriales complejos`);
  }

  const totalCells = rows.reduce((acc, r) => acc + r.length, 0);
  const nonEmptyCells = nonEmptyLengths.length;
  const fillRatio = totalCells > 0 ? nonEmptyCells / totalCells : 0;

  if (fillRatio < 0.28) {
    score -= 0.3;
    reasons.push(`Baja densidad de celdas con texto (${Math.round(fillRatio * 100)}%)`);
  }

  score = Math.max(0, Math.min(1, Number(score.toFixed(2))));
  return {
    isRealTable: true,
    reliable: score >= 0.62 && imagesInside === 0 && curvesInside < 10,
    score,
    reasons,
  };
}

/**
 * Estimates what fraction of vertical Y-bands on the page contain genuinely separated
 * multi-column text blocks (excluding normal single-column body lines or inline styles).
 */
function computeMultiColumnBandRatio(
  tokens: PdfToken[],
  pageWidth: number
): number {
  if (tokens.length < 6) return 0;

  // Group into vertical bands of ~12pt height
  const bandMap = new Map<number, PdfToken[]>();
  for (const tok of tokens) {
    const band = Math.round(((tok.y0 + tok.y1) / 2) / 14);
    const list = bandMap.get(band);
    if (list) list.push(tok);
    else bandMap.set(band, [tok]);
  }

  let totalBands = 0;
  let multiColBands = 0;
  const minGap = Math.max(24, pageWidth * 0.08);

  for (const bandTokens of bandMap.values()) {
    if (bandTokens.length === 0) continue;
    totalBands++;
    if (bandTokens.length < 2) continue;

    const sorted = [...bandTokens].sort((a, b) => a.x0 - b.x0);
    let clusters = 1;
    let prevX1 = sorted[0].x1;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].x0 - prevX1 >= minGap) {
        clusters++;
      }
      prevX1 = Math.max(prevX1, sorted[i].x1);
    }
    if (clusters >= 2) multiColBands++;
  }

  return totalBands > 0 ? multiColBands / totalBands : 0;
}

/**
 * Computes real quantitative visual & structural complexity metrics for a single PDF page.
 */
export function buildPageComplexityMetrics(params: {
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  tokens: PdfToken[];
  meaningfulChars: number;
  rotatedTextCount: number;
  duplicateOverstrikeCount: number;
  opStats: OperatorComplexityStats;
  mergedGraphics: DetectedGraphicBox[];
  gridRegions: VectorGridRegion[];
  complexTableCount: number;
}): PageComplexityMetrics {
  const {
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    tokens,
    meaningfulChars,
    rotatedTextCount,
    duplicateOverstrikeCount,
    opStats,
    mergedGraphics,
    gridRegions,
    complexTableCount,
  } = params;

  const pageArea = Math.max(1, pageWidthPt * pageHeightPt);
  const rawImgs = opStats.rawImageBoxes;

  let totalImgArea = 0;
  for (const g of mergedGraphics) {
    if (g.kind === "image") {
      totalImgArea += (g.x1 - g.x0) * (g.y1 - g.y0);
    }
  }
  const totalImageAreaRatio = Math.min(1, totalImgArea / pageArea);

  let overlappingImagePairs = 0;
  let sideBySideImagePairs = 0;
  for (let a = 0; a < rawImgs.length; a++) {
    for (let b = a + 1; b < rawImgs.length; b++) {
      if (overlapArea(rawImgs[a], rawImgs[b]) > 18) {
        overlappingImagePairs++;
      }
      const yOverlap =
        Math.min(rawImgs[a].y1, rawImgs[b].y1) - Math.max(rawImgs[a].y0, rawImgs[b].y0);
      const minH = Math.min(rawImgs[a].y1 - rawImgs[a].y0, rawImgs[b].y1 - rawImgs[b].y0);
      const xGap = Math.max(rawImgs[b].x0 - rawImgs[a].x1, rawImgs[a].x0 - rawImgs[b].x1);
      if (minH > 0 && yOverlap / minH >= 0.35 && xGap > 4) {
        sideBySideImagePairs++;
      }
    }
  }

  let textNearImageCount = 0;
  let textInsideImageCount = 0;
  for (const tok of tokens) {
    const cx = (tok.x0 + tok.x1) / 2;
    const cy = (tok.y0 + tok.y1) / 2;
    const inside = rawImgs.some(
      (im) => cx >= im.x0 && cx <= im.x1 && cy >= im.y0 && cy <= im.y1
    );
    if (inside) textInsideImageCount++;
    const near = rawImgs.some(
      (im) =>
        tok.x1 >= im.x0 - 18 &&
        tok.x0 <= im.x1 + 18 &&
        tok.y1 >= im.y0 - 18 &&
        tok.y0 <= im.y1 + 18
    );
    if (near) textNearImageCount++;
  }

  const textNearImageRatio =
    tokens.length > 0 ? textNearImageCount / tokens.length : 0;

  return {
    pageNumber,
    pageWidthPt,
    pageHeightPt,
    orientation: pageWidthPt > pageHeightPt * 1.05 ? "landscape" : "portrait",
    charCount: meaningfulChars,
    tokenCount: tokens.length,
    hasNativeText: meaningfulChars >= 20,
    rawImageCount: rawImgs.length,
    mergedGraphicCount: mergedGraphics.length,
    totalImageAreaRatio: Number(totalImageAreaRatio.toFixed(3)),
    overlappingImagePairs,
    sideBySideImagePairs,
    curvePathCount: opStats.curvePathCount,
    diagonalPathCount: opStats.diagonalPathCount,
    hLineCount: opStats.hLineCount,
    vLineCount: opStats.vLineCount,
    rectCount: opStats.rectCount,
    coloredChartCount: opStats.coloredChartCount,
    textNearImageCount,
    textNearImageRatio: Number(textNearImageRatio.toFixed(3)),
    textInsideImageCount,
    multiColumnBandRatio: Number(
      computeMultiColumnBandRatio(tokens, pageWidthPt).toFixed(3)
    ),
    vectorTableCount: gridRegions.length,
    complexTableCount,
    rotatedTextCount,
    duplicateOverstrikeCount,
  };
}

/**
 * Automatic confidence-based page classifier (PDF to Word 2.0).
 *
 * Classifies every digital page purely from its own geometric, textual, and vector
 * features (never by filename or document page count):
 * - "table"   : Aligned H/V grid with regular text columns and 0/few images -> NEVER rendered
 *               as an image in Editable mode; always reconstructed as an editable Word table!
 * - "complex" : Many images or dense vector drawings, scattered labels/callouts, or low
 *               reconstruction confidence -> preserved as high-res image + clean readable text.
 * - "simple"  : Clean single-column text, headings, paragraphs, and lists.
 * - "mixed"   : Editable text combined with standalone images or smaller inline tables.
 */
export function classifyDigitalPage(
  metrics: PageComplexityMetrics,
  mode: ConversionMode
): PageConversionDecision {
  const reasons: string[] = [];
  const nonAxisVectors = metrics.curvePathCount + metrics.diagonalPathCount;

  // FIRST: Explicit DATA TABLE page detection ("ES TABLA")
  // Conditions: 0 or few images (<= 2), aligned H/V grid forming real table(s),
  // regular columnar text, and no complex graphical cells inside the table.
  const isCleanTablePage =
    metrics.vectorTableCount > 0 &&
    metrics.complexTableCount === 0 &&
    metrics.rawImageCount <= 2 &&
    metrics.overlappingImagePairs === 0 &&
    metrics.textInsideImageCount === 0 &&
    nonAxisVectors < 45;

  if (isCleanTablePage) {
    const strategy: PageOutputStrategy =
      mode === "fidelity" ? "visual-page" : "editable-mixed";
    return {
      pageNumber: metrics.pageNumber,
      category: "table",
      strategy,
      confidence: 0.96,
      isEditable: strategy !== "visual-page",
      reasons: [
        mode === "fidelity"
          ? "Tabla estructurada conservada visualmente en modo Máxima Fidelidad"
          : `Página de tabla estructurada (${metrics.hLineCount} líneas H, ${metrics.vLineCount} líneas V) — reconstruida como tabla editable`,
      ],
      metrics,
    };
  }

  let penalty = 0;

  // 1. Overlapping graphic compositions (badges/arrows layered on photos)
  if (metrics.overlappingImagePairs >= 1) {
    const p = Math.min(0.45, 0.22 + metrics.overlappingImagePairs * 0.1);
    penalty += p;
    reasons.push(
      `${metrics.overlappingImagePairs} composición(es) de imágenes superpuestas`
    );
  }

  // 2. Multi-column illustrated step grids (photos arranged side-by-side in rows)
  if (metrics.sideBySideImagePairs >= 2) {
    const p = Math.min(0.5, 0.25 + metrics.sideBySideImagePairs * 0.06);
    penalty += p;
    reasons.push(
      `Secuencia ilustrada horizontal (${metrics.sideBySideImagePairs} pares de imágenes en paralelo)`
    );
  }

  // 3. High density of embedded images / icons
  if (metrics.rawImageCount >= 5) {
    const p = Math.min(0.45, 0.2 + (metrics.rawImageCount - 4) * 0.05);
    penalty += p;
    reasons.push(`Alta densidad de elementos gráficos (${metrics.rawImageCount} imágenes)`);
  }

  // 4. Dense non-axis vector artwork (diagrams, arrows, technical icons, callout lines)
  if (nonAxisVectors >= 60) {
    const p = Math.min(0.5, 0.28 + Math.min(200, nonAxisVectors - 60) * 0.0015);
    penalty += p;
    reasons.push(
      `Gráficos vectoriales complejos (${metrics.curvePathCount} curvas, ${metrics.diagonalPathCount} diagonales)`
    );
  } else if (nonAxisVectors >= 25 && metrics.rawImageCount >= 2) {
    penalty += 0.22;
    reasons.push(
      `Composición mixta con ${nonAxisVectors} trazos vectoriales y ${metrics.rawImageCount} imágenes`
    );
  }

  // 5. Text tightly coupled to images (callout labels, step numbers, captions around photos)
  if (metrics.textInsideImageCount >= 2) {
    penalty += 0.35;
    reasons.push(
      `${metrics.textInsideImageCount} textos superpuestos sobre imágenes`
    );
  } else if (metrics.textNearImageCount >= 8 && metrics.textNearImageRatio >= 0.22) {
    penalty += 0.28;
    reasons.push(
      `${metrics.textNearImageCount} rótulos/instrucciones acoplados a imágenes`
    );
  }

  // 6. Tables containing embedded images or dense graphical symbols
  if (metrics.complexTableCount > 0) {
    penalty += 0.38;
    reasons.push(
      `${metrics.complexTableCount} tabla(s) con imágenes o símbolos gráficos complejos`
    );
  }

  // 7. Heavy multi-column text combined with graphics (cannot be linearized safely)
  if (
    metrics.multiColumnBandRatio >= 0.35 &&
    (metrics.rawImageCount >= 2 || nonAxisVectors >= 40)
  ) {
    penalty += 0.24;
    reasons.push(
      `Diseño multicolumna con elementos gráficos (${Math.round(metrics.multiColumnBandRatio * 100)}% filas paralelas)`
    );
  }

  // 8. Rotated text blocks (vertical labels, angled callouts)
  if (metrics.rotatedTextCount >= 3) {
    penalty += 0.22;
    reasons.push(`${metrics.rotatedTextCount} textos rotados`);
  }

  // 9. Graphic cover / poster page (sparse title text + hero photo + vector brand artwork)
  if (
    metrics.tokenCount <= 12 &&
    metrics.charCount < 180 &&
    metrics.rawImageCount >= 1 &&
    nonAxisVectors >= 15
  ) {
    penalty += 0.42;
    reasons.push(
      "Portada o lámina gráfica con diseño visual (foto + arte vectorial + texto escaso)"
    );
  }

  const confidence = Math.max(0.05, Math.min(1, Number((1 - penalty).toFixed(2))));

  // Determine structural category independent of user mode
  let category: PageComplexityCategory;
  if (confidence < 0.62) {
    category = "complex";
  } else if (
    metrics.rawImageCount > 0 ||
    metrics.mergedGraphicCount > 0 ||
    metrics.coloredChartCount > 0 ||
    metrics.vectorTableCount > 0 ||
    nonAxisVectors >= 12 ||
    metrics.multiColumnBandRatio >= 0.35
  ) {
    category = "mixed";
  } else {
    category = "simple";
  }

  // Decide final rendering strategy based on mode + confidence
  let strategy: PageOutputStrategy;
  if (mode === "fidelity") {
    // Fidelity mode prioritizes 1:1 visual appearance: only ultra-clean plain text pages
    // without graphical banners, images, tables, or decorative frames remain pure editable text.
    const hasVisualDesign =
      category !== "simple" ||
      metrics.rawImageCount > 0 ||
      metrics.coloredChartCount > 0 ||
      metrics.curvePathCount + metrics.diagonalPathCount + metrics.rectCount >= 4 ||
      metrics.hLineCount + metrics.vLineCount >= 4 ||
      metrics.multiColumnBandRatio >= 0.15;

    if (hasVisualDesign) {
      strategy = "visual-page";
      if (reasons.length === 0) {
        reasons.push(
          "Modo Máxima Fidelidad: página con diseño visual conservada como imagen de alta resolución"
        );
      }
    } else {
      strategy = "editable-text";
      reasons.push("Página de texto plano sin elementos gráficos (editable)");
    }
  } else {
    // Editable mode maximizes editability while falling back to high-res visual ONLY
    // when reconstruction confidence is too low to guarantee an accurate Word layout.
    if (category === "complex") {
      strategy = "visual-page";
    } else if (category === "mixed") {
      strategy = "editable-mixed";
      if (reasons.length === 0) {
        reasons.push(
          metrics.coloredChartCount > 0
            ? `Página mixta con texto editable y ${metrics.coloredChartCount} gráfico(s) vectorial(es) conservado(s)`
            : metrics.vectorTableCount > 0
              ? "Página mixta con tabla estructurada y texto editable"
              : "Página mixta con texto editable e imágenes conservadas"
        );
      }
    } else {
      strategy = "editable-text";
      reasons.push("Página simple de texto, títulos y listas (100% editable)");
    }
  }

  return {
    pageNumber: metrics.pageNumber,
    category,
    strategy,
    confidence,
    isEditable: strategy !== "visual-page",
    reasons,
    metrics,
  };
}
