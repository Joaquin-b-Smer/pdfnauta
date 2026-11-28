import type {
  BoundingBox,
  EmbeddedImageBox,
  PageRegion,
  PdfToken,
} from "./types";

export interface ScannedRasterGrid {
  hLines: number[]; // Y positions in canvas pixel coordinates
  vLines: number[]; // X positions in canvas pixel coordinates
  hasStrongGrid: boolean;
}

/**
 * Inspects a grayscale canvas region for long dark horizontal & vertical
 * table rules (scanned table grid lines) using fast 1D pixel projection.
 */
export function detectRasterGridLinesInCanvas(
  canvas: HTMLCanvasElement
): ScannedRasterGrid {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || canvas.width < 80 || canvas.height < 60) {
    return { hLines: [], vLines: [], hasStrongGrid: false };
  }

  const w = canvas.width;
  const h = canvas.height;
  const data = ctx.getImageData(0, 0, w, h).data;
  const darkThreshold = 155;

  // Detect horizontal rules: rows with a contiguous dark run >= 32% of width
  const rawH: number[] = [];
  const minHRun = Math.floor(w * 0.32);
  for (let y = 2; y < h - 2; y += 2) {
    let run = 0;
    let maxRun = 0;
    const rowOff = y * w * 4;
    for (let x = 0; x < w; x += 2) {
      if (data[rowOff + x * 4] < darkThreshold) {
        run += 2;
        if (run > maxRun) maxRun = run;
      } else {
        run = 0;
      }
    }
    if (maxRun >= minHRun) rawH.push(y);
  }

  // Detect vertical rules: columns with a contiguous dark run >= 25% of height
  const rawV: number[] = [];
  const minVRun = Math.floor(h * 0.25);
  for (let x = 2; x < w - 2; x += 2) {
    let run = 0;
    let maxRun = 0;
    for (let y = 0; y < h; y += 2) {
      if (data[(y * w + x) * 4] < darkThreshold) {
        run += 2;
        if (run > maxRun) maxRun = run;
      } else {
        run = 0;
      }
    }
    if (maxRun >= minVRun) rawV.push(x);
  }

  const cluster = (vals: number[], tol: number): number[] => {
    if (vals.length === 0) return [];
    const out: number[] = [];
    let sum = vals[0];
    let cnt = 1;
    for (let i = 1; i < vals.length; i++) {
      if (vals[i] - sum / cnt <= tol) {
        sum += vals[i];
        cnt++;
      } else {
        out.push(Math.round(sum / cnt));
        sum = vals[i];
        cnt = 1;
      }
    }
    out.push(Math.round(sum / cnt));
    return out;
  };

  const hLines = cluster(rawH, 10);
  const vLines = cluster(rawV, 10);

  return {
    hLines,
    vLines,
    hasStrongGrid: hLines.length >= 3 && vLines.length >= 3,
  };
}

/**
 * Measures how much of an embedded image region is already covered by clean
 * digital PDF text (to avoid running redundant OCR over text-over-background images).
 */
export function computeDigitalCoverageOfImage(
  imageBox: EmbeddedImageBox,
  digitalTokens: PdfToken[]
): { tokenCount: number; charCount: number; coverageRatio: number } {
  let tokenCount = 0;
  let charCount = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const tok of digitalTokens) {
    const cx = (tok.x0 + tok.x1) / 2;
    const cy = (tok.y0 + tok.y1) / 2;
    if (
      cx >= imageBox.x0 - 4 &&
      cx <= imageBox.x1 + 4 &&
      cy >= imageBox.y0 - 4 &&
      cy <= imageBox.y1 + 4
    ) {
      tokenCount++;
      charCount += tok.text.replace(/\s+/g, "").length;
      minX = Math.min(minX, tok.x0);
      maxX = Math.max(maxX, tok.x1);
      minY = Math.min(minY, tok.y0);
      maxY = Math.max(maxY, tok.y1);
    }
  }

  if (tokenCount === 0) {
    return { tokenCount: 0, charCount: 0, coverageRatio: 0 };
  }

  const coveredArea = Math.max(0, maxX - minX) * Math.max(0, maxY - minY);
  const imgArea = Math.max(1, (imageBox.x1 - imageBox.x0) * (imageBox.y1 - imageBox.y0));
  return {
    tokenCount,
    charCount,
    coverageRatio: Math.min(1, coveredArea / imgArea),
  };
}

export interface RegionClassification {
  kind: "scanned-table" | "image-text" | "diagram-illustration";
  reason: string;
}

/**
 * Classifies an OCR-processed image region into:
 * - "scanned-table": genuine structured rows + aligned columns (or strong raster grid lines)
 * - "image-text": readable prose / paragraphs / bullets inside an image (not a table)
 * - "diagram-illustration": technical drawing, machine illustration, schematic with
 *   scattered callout labels, arrows, or low tabular alignment (excluded from Excel tables!)
 */
export function classifyOcrImageRegion(params: {
  tokens: PdfToken[];
  regionBox: BoundingBox;
  rasterGrid: ScannedRasterGrid;
}): RegionClassification {
  const { tokens, regionBox, rasterGrid } = params;

  if (tokens.length < 4) {
    return {
      kind: "diagram-illustration",
      reason: "Imagen gráfica o ilustración sin contenido tabular suficiente.",
    };
  }

  const regionW = Math.max(1, regionBox.x1 - regionBox.x0);
  const regionH = Math.max(1, regionBox.y1 - regionBox.y0);

  // 1. Strong raster grid lines with tokens -> scanned table
  if (rasterGrid.hasStrongGrid && tokens.length >= 6) {
    return {
      kind: "scanned-table",
      reason: `Tabla escaneada detectada con ${rasterGrid.hLines.length} líneas horizontales y ${rasterGrid.vLines.length} verticales.`,
    };
  }

  // 2. Cluster tokens into visual horizontal rows
  const fontSizes = tokens.map((t) => t.fontSize).sort((a, b) => a - b);
  const medFont = fontSizes[Math.floor(fontSizes.length / 2)] || 10;
  const yTol = Math.max(4, medFont * 0.6);

  const sorted = [...tokens].sort((a, b) => {
    const ya = (a.y0 + a.y1) / 2;
    const yb = (b.y0 + b.y1) / 2;
    if (Math.abs(ya - yb) > yTol) return ya - yb;
    return a.x0 - b.x0;
  });

  const rows: PdfToken[][] = [];
  for (const tok of sorted) {
    const yc = (tok.y0 + tok.y1) / 2;
    const last = rows[rows.length - 1];
    if (last) {
      const lastY =
        last.reduce((sum, item) => sum + (item.y0 + item.y1) / 2, 0) / last.length;
      if (Math.abs(yc - lastY) <= yTol) {
        last.push(tok);
        continue;
      }
    }
    rows.push([tok]);
  }

  // Compute horizontal segments per row (gaps >= 2.2x char width or 2.8% of region width)
  const colGap = Math.max(12, medFont * 1.4, regionW * 0.028);
  const rowSegCounts: number[] = [];
  const segX0s: number[] = [];
  let shortIsolatedRows = 0;
  let proseRows = 0;

  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    let segCount = 1;
    let segStart = row[0].x0;
    let prevEnd = row[0].x1;
    segX0s.push(segStart);

    for (let i = 1; i < row.length; i++) {
      if (row[i].x0 - prevEnd >= colGap) {
        segCount++;
        segStart = row[i].x0;
        segX0s.push(segStart);
      }
      prevEnd = Math.max(prevEnd, row[i].x1);
    }

    rowSegCounts.push(segCount);
    const totalWords = row.length;
    const lineSpan = prevEnd - row[0].x0;

    if (segCount === 1 && totalWords >= 5 && lineSpan >= regionW * 0.35) {
      proseRows++;
    }
    if (totalWords <= 2 && lineSpan < regionW * 0.22) {
      shortIsolatedRows++;
    }
  }

  const totalRows = rows.length;
  const multiColRows = rowSegCounts.filter((c) => c >= 2).length;
  const multiColRatio = totalRows > 0 ? multiColRows / totalRows : 0;

  // Measure column X-alignment strength across rows (real tables align vertically in shared X anchors!)
  const anchorTol = Math.max(12, regionW * 0.032);
  const xClusters: { center: number; count: number }[] = [];
  for (const x of [...segX0s].sort((a, b) => a - b)) {
    const last = xClusters[xClusters.length - 1];
    if (last && Math.abs(x - last.center) <= anchorTol) {
      last.center = (last.center * last.count + x) / (last.count + 1);
      last.count++;
    } else {
      xClusters.push({ center: x, count: 1 });
    }
  }
  const strongColumnAnchors = xClusters.filter((c) => c.count >= 3).length;
  const alignedSegs = xClusters
    .filter((c) => c.count >= 3)
    .reduce((sum, c) => sum + c.count, 0);
  const alignmentRatio = segX0s.length > 0 ? alignedSegs / segX0s.length : 0;

  // Measure average OCR confidence (technical line drawings with arrows produce many low-conf fragments)
  const confs = tokens
    .map((t) => t.confidence)
    .filter((c): c is number => typeof c === "number");
  const avgConf = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : 80;

  // Measure text bounding-box density vs image area (diagrams have sparse labels across huge canvas)
  const totalWordArea = tokens.reduce(
    (sum, t) => sum + Math.max(1, (t.x1 - t.x0) * (t.y1 - t.y0)),
    0
  );
  const textAreaRatio = totalWordArea / (regionW * regionH);

  // Scanned table criteria: >= 3 multi-col rows + >= 2 vertically aligned column anchors + coherent alignment
  if (
    multiColRows >= 3 &&
    strongColumnAnchors >= 2 &&
    alignmentRatio >= 0.45 &&
    multiColRatio >= 0.35 &&
    avgConf >= 50
  ) {
    return {
      kind: "scanned-table",
      reason: `Tabla escaneada (${multiColRows} filas multicolumna y ${strongColumnAnchors} columnas alineadas).`,
    };
  }

  // Prose / instruction page inside image (like manual intro with paragraphs & bullets, e.g. Page 1)
  if (proseRows >= 4 && proseRows / Math.max(1, totalRows) >= 0.35 && avgConf >= 55) {
    return {
      kind: "image-text",
      reason: "Texto corrido / instrucciones dentro de imagen (sin estructura de tabla).",
    };
  }

  // Technical diagram / machine illustration (e.g. Page 2): scattered callout labels, low alignment, low text density
  if (
    shortIsolatedRows / Math.max(1, totalRows) >= 0.4 ||
    alignmentRatio < 0.45 ||
    textAreaRatio < 0.04 ||
    avgConf < 55
  ) {
    return {
      kind: "diagram-illustration",
      reason: "Diagrama o ilustración técnica con etiquetas aisladas (omitida para no generar filas erróneas).",
    };
  }

  return {
    kind: "image-text",
    reason: "Contenido textual en imagen sin columnas tabulares consistentes.",
  };
}

/**
 * Checks whether a digital-text page looks predominantly like a technical vector
 * diagram (many diagonal/curved vector paths + scattered isolated short callouts)
 * so we don't convert vector schematics into bogus Excel tables.
 */
export function isDigitalVectorDiagram(
  tokens: PdfToken[],
  nonAxisPathCount: number,
  pageWidth: number
): boolean {
  if (nonAxisPathCount < 80) return false;
  if (tokens.length === 0) return true;

  const shortTokens = tokens.filter((t) => t.text.trim().length <= 12).length;
  const avgLen =
    tokens.reduce((sum, t) => sum + t.text.trim().length, 0) / tokens.length;
  const xs = tokens.map((t) => t.x0);
  const spread = Math.max(...xs) - Math.min(...xs);

  return (
    nonAxisPathCount >= 120 &&
    shortTokens / tokens.length >= 0.75 &&
    avgLen <= 9 &&
    spread >= pageWidth * 0.45
  );
}

export function buildRegionSummaryText(regions: PageRegion[]): string {
  const counts: Record<string, number> = {};
  for (const r of regions) {
    counts[r.kind] = (counts[r.kind] || 0) + 1;
  }
  return Object.entries(counts)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");
}
