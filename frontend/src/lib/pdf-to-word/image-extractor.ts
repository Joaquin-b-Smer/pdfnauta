"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type { BoundingBox, VectorGridRegion } from "@/lib/pdf-to-excel/types";
import type { OperatorComplexityStats } from "@/lib/pdf-to-word/page-classifier";
import type {
  CapturedWordGraphic,
  DetectedGraphicBox,
} from "@/lib/pdf-to-word/types";

type Mat6 = [number, number, number, number, number, number];

const REGION_RENDER_DPI = 200;
const FULL_PAGE_RENDER_DPI = 240;
const MAX_RENDER_SIDE_PX = 2800;

function multiplyMatrix(m1: Mat6, m2: Mat6): Mat6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m: Mat6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function boxesOverlap(a: BoundingBox, b: BoundingBox, pad = 0): boolean {
  return !(
    a.x1 + pad < b.x0 ||
    b.x1 + pad < a.x0 ||
    a.y1 + pad < b.y0 ||
    b.y1 + pad < a.y0
  );
}

function overlapRatio(inner: BoundingBox, outer: BoundingBox): number {
  const ix = Math.max(0, Math.min(inner.x1, outer.x1) - Math.max(inner.x0, outer.x0));
  const iy = Math.max(0, Math.min(inner.y1, outer.y1) - Math.max(inner.y0, outer.y0));
  const area = Math.max(1, (inner.x1 - inner.x0) * (inner.y1 - inner.y0));
  return (ix * iy) / area;
}

/**
 * Computes Word 96-DPI pixel dimensions preserving the exact original aspect ratio
 * within the target page's printable area (never stretching or overflowing).
 */
export function computeProportionalWordSize(
  widthPt: number,
  heightPt: number,
  maxWidthPt = 445,
  maxHeightPt = 560
): { wordWidthPx: number; wordHeightPx: number } {
  const safeW = Math.max(1, widthPt);
  const safeH = Math.max(1, heightPt);
  const maxW = Math.max(48, maxWidthPt * (96 / 72));
  const maxH = Math.max(48, maxHeightPt * (96 / 72));
  const natW = safeW * (96 / 72);
  const natH = safeH * (96 / 72);
  const scale = Math.min(1, maxW / natW, maxH / natH);
  return {
    wordWidthPx: Math.max(18, Math.round(natW * scale)),
    wordHeightPx: Math.max(18, Math.round(natH * scale)),
  };
}

export function inferHorizontalAlignment(
  box: BoundingBox,
  pageWidth: number
): "left" | "center" | "right" {
  const centerRatio = ((box.x0 + box.x1) / 2) / Math.max(1, pageWidth);
  const widthRatio = (box.x1 - box.x0) / Math.max(1, pageWidth);
  if (widthRatio >= 0.65) return "center";
  if (centerRatio <= 0.38) return "left";
  if (centerRatio >= 0.62) return "right";
  return "center";
}

/**
 * Single-pass inspection of a PDF page's operator list returning BOTH:
 * 1. Exact complexity stats for the page classifier.
 * 2. Deduplicated & composition-merged graphic regions (raster images + vector diagrams/logos).
 */
export async function inspectPageGraphicsAndOperators(
  page: PDFPageProxy,
  tableGridRegions: VectorGridRegion[]
): Promise<{
  opStats: OperatorComplexityStats;
  graphics: DetectedGraphicBox[];
}> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const vp = page.getViewport({ scale: 1 });
  const pageW = Math.max(1, vp.width);
  const pageH = Math.max(1, vp.height);
  const pageArea = pageW * pageH;

  const rawImageBoxes: BoundingBox[] = [];
  const vectorGraphicBoxes: BoundingBox[] = [];
  let curvePathCount = 0;
  let diagonalPathCount = 0;
  let hLineCount = 0;
  let vLineCount = 0;
  let rectCount = 0;

  try {
    const opList = await page.getOperatorList();
    let ctm: Mat6 = [1, 0, 0, 1, 0, 0];
    const stack: Mat6[] = [];
    const maxOps = Math.min(opList.fnArray.length, 80_000);

    for (let i = 0; i < maxOps; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm] as Mat6);
      } else if (fn === OPS.restore) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push([...ctm] as Mat6);
        const m = Array.isArray(args) && Array.isArray(args[0]) ? args[0] : null;
        if (m && m.length >= 6) {
          ctm = multiplyMatrix(ctm, [
            Number(m[0]),
            Number(m[1]),
            Number(m[2]),
            Number(m[3]),
            Number(m[4]),
            Number(m[5]),
          ]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        ctm = multiplyMatrix(ctm, [
          Number(args[0]),
          Number(args[1]),
          Number(args[2]),
          Number(args[3]),
          Number(args[4]),
          Number(args[5]),
        ]);
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const corners = [
          applyPoint(ctm, 0, 0),
          applyPoint(ctm, 1, 0),
          applyPoint(ctm, 0, 1),
          applyPoint(ctm, 1, 1),
        ];
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => pageH - c[1]);
        const x0 = Math.max(0, Math.min(...xs));
        const y0 = Math.max(0, Math.min(...ys));
        const x1 = Math.min(pageW, Math.max(...xs));
        const y1 = Math.min(pageH, Math.max(...ys));
        const w = x1 - x0;
        const h = y1 - y0;

        // Keep even small icons/badges (>= 14x14 pt) so icons never disappear!
        if (w >= 14 && h >= 14) {
          rawImageBoxes.push({ x0, y0, x1, y1 });
        }
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const subOps: number[] = args[0] || [];
        const coords: number[] = args[1] || [];
        let ci = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let hasCurve = false;
        let hasDiag = false;
        let cx = 0;
        let cy = 0;

        const includePt = (px: number, pyPdf: number) => {
          const [tx, tyPdf] = applyPoint(ctm, px, pyPdf);
          const ty = pageH - tyPdf;
          if (tx < minX) minX = tx;
          if (tx > maxX) maxX = tx;
          if (ty < minY) minY = ty;
          if (ty > maxY) maxY = ty;
        };

        for (let s = 0; s < subOps.length; s++) {
          const op = subOps[s];
          if (op === OPS.moveTo) {
            cx = coords[ci++];
            cy = coords[ci++];
            includePt(cx, cy);
          } else if (op === OPS.lineTo) {
            const nx = coords[ci++];
            const ny = coords[ci++];
            const [ax, ay] = applyPoint(ctm, cx, cy);
            const [bx, by] = applyPoint(ctm, nx, ny);
            const dx = Math.abs(bx - ax);
            const dy = Math.abs(by - ay);
            if (dx > 8 && dy <= 1.5) hLineCount++;
            else if (dy > 8 && dx <= 1.5) vLineCount++;
            else if (dx > 3 && dy > 3) hasDiag = true;
            includePt(nx, ny);
            cx = nx;
            cy = ny;
          } else if (op === OPS.curveTo) {
            hasCurve = true;
            includePt(coords[ci++], coords[ci++]);
            includePt(coords[ci++], coords[ci++]);
            cx = coords[ci++];
            cy = coords[ci++];
            includePt(cx, cy);
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            hasCurve = true;
            includePt(coords[ci++], coords[ci++]);
            cx = coords[ci++];
            cy = coords[ci++];
            includePt(cx, cy);
          } else if (op === OPS.rectangle) {
            rectCount++;
            const rx = coords[ci++];
            const ry = coords[ci++];
            const rw = coords[ci++];
            const rh = coords[ci++];
            const [ax, ay] = applyPoint(ctm, rx, ry);
            const [bx, by] = applyPoint(ctm, rx + rw, ry + rh);
            const absW = Math.abs(bx - ax);
            const absH = Math.abs(by - ay);
            if (absH <= 3.5 && absW >= 12) hLineCount++;
            else if (absW <= 3.5 && absH >= 10) vLineCount++;
            includePt(rx, ry);
            includePt(rx + rw, ry + rh);
          }
        }

        if (hasCurve) curvePathCount++;
        if (hasDiag) diagonalPathCount++;

        if ((hasCurve || hasDiag) && Number.isFinite(minX)) {
          const box: BoundingBox = {
            x0: Math.max(0, minX),
            y0: Math.max(0, minY),
            x1: Math.min(pageW, maxX),
            y1: Math.min(pageH, maxY),
          };
          const bw = box.x1 - box.x0;
          const bh = box.y1 - box.y0;
          if (bw >= 3 && bh >= 3 && bw * bh < pageArea * 0.85) {
            vectorGraphicBoxes.push(box);
          }
        }
      }
    }
  } catch {
    // Non-fatal: return empty graphic stats
  }

  // 1. Merge overlapping / overlaid raster images (e.g. photo + overlaid step badge or alpha mask)
  // so related visual elements stay intact as ONE composition and never duplicate!
  const mergedImages: DetectedGraphicBox[] = [];
  if (rawImageBoxes.length > 0) {
    const visited = new Array(rawImageBoxes.length).fill(false);
    const mergePad = 5;

    for (let i = 0; i < rawImageBoxes.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const queue = [i];
      let count = 0;
      let x0 = rawImageBoxes[i].x0;
      let y0 = rawImageBoxes[i].y0;
      let x1 = rawImageBoxes[i].x1;
      let y1 = rawImageBoxes[i].y1;

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const curr = rawImageBoxes[idx];
        count++;
        x0 = Math.min(x0, curr.x0);
        y0 = Math.min(y0, curr.y0);
        x1 = Math.max(x1, curr.x1);
        y1 = Math.max(y1, curr.y1);

        for (let j = 0; j < rawImageBoxes.length; j++) {
          if (!visited[j] && boxesOverlap(curr, rawImageBoxes[j], mergePad)) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }

      const w = x1 - x0;
      const h = y1 - y0;
      if (w >= 16 && h >= 16) {
        mergedImages.push({
          kind: "image",
          x0,
          y0,
          x1,
          y1,
          areaRatio: Math.min(1, (w * h) / pageArea),
          memberCount: count,
        });
      }
    }
  }

  // 2. Cluster non-axis vector paths outside clean tables into cohesive logos/diagrams
  const outsideTableVectors = vectorGraphicBoxes.filter(
    (vb) => !tableGridRegions.some((tg) => overlapRatio(vb, tg) >= 0.5)
  );
  const diagrams: DetectedGraphicBox[] = [];
  if (outsideTableVectors.length >= 6) {
    const visited = new Array(outsideTableVectors.length).fill(false);
    const pad = 16;

    for (let i = 0; i < outsideTableVectors.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const queue = [i];
      let count = 0;
      let x0 = outsideTableVectors[i].x0;
      let y0 = outsideTableVectors[i].y0;
      let x1 = outsideTableVectors[i].x1;
      let y1 = outsideTableVectors[i].y1;

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const curr = outsideTableVectors[idx];
        count++;
        x0 = Math.min(x0, curr.x0);
        y0 = Math.min(y0, curr.y0);
        x1 = Math.max(x1, curr.x1);
        y1 = Math.max(y1, curr.y1);

        for (let j = 0; j < outsideTableVectors.length; j++) {
          if (!visited[j] && boxesOverlap(curr, outsideTableVectors[j], pad)) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }

      const w = x1 - x0;
      const h = y1 - y0;
      const candidate: DetectedGraphicBox = {
        kind: "diagram",
        x0: Math.max(0, x0 - 4),
        y0: Math.max(0, y0 - 4),
        x1: Math.min(pageW, x1 + 4),
        y1: Math.min(pageH, y1 + 4),
        areaRatio: Math.min(1, (w * h) / pageArea),
        memberCount: count,
      };

      const coveredByImage = mergedImages.some(
        (img) => overlapRatio(candidate, img) >= 0.65
      );
      if (count >= 6 && w >= 32 && h >= 22 && !coveredByImage) {
        diagrams.push(candidate);
      }
    }
  }

  return {
    opStats: {
      rawImageBoxes,
      vectorGraphicBoxes,
      curvePathCount,
      diagonalPathCount,
      hLineCount,
      vLineCount,
      rectCount,
    },
    graphics: [...mergedImages, ...diagrams].sort((a, b) => a.y0 - b.y0),
  };
}

function isCanvasMostlyBlank(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || canvas.width < 4 || canvas.height < 4) return true;

  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const totalPixels = canvas.width * canvas.height;
  const step = Math.max(1, Math.floor(totalPixels / 2500));
  const firstR = data[0];
  const firstG = data[1];
  const firstB = data[2];
  let differing = 0;
  let sampled = 0;

  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    sampled++;
    if (
      Math.abs(data[idx] - firstR) > 12 ||
      Math.abs(data[idx + 1] - firstG) > 12 ||
      Math.abs(data[idx + 2] - firstB) > 12
    ) {
      differing++;
    }
  }

  return sampled === 0 || differing / sampled < 0.006;
}

async function canvasToGraphicBytes(
  canvas: HTMLCanvasElement,
  preferLosslessPng: boolean
): Promise<{ data: Uint8Array; format: "png" | "jpg" }> {
  const mime = preferLosslessPng ? "image/png" : "image/jpeg";
  const quality = preferLosslessPng ? undefined : 0.91;

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("No se pudo codificar la imagen"))),
      mime,
      quality
    );
  });

  return {
    data: new Uint8Array(await blob.arrayBuffer()),
    format: preferLosslessPng ? "png" : "jpg",
  };
}

/**
 * Renders the PDF page once at crisp resolution (200 DPI) and crops every detected image,
 * vector diagram, or visual table region cleanly with exact aspect ratio preserved.
 */
export async function captureGraphicRegionsFromPage(
  page: PDFPageProxy,
  regions: DetectedGraphicBox[],
  maxPrintableWidthPt: number,
  maxPrintableHeightPt: number
): Promise<CapturedWordGraphic[]> {
  if (regions.length === 0) return [];

  const baseVp = page.getViewport({ scale: 1 });
  const longest = Math.max(baseVp.width, baseVp.height, 1);
  const scale = Math.min(REGION_RENDER_DPI / 72, MAX_RENDER_SIDE_PX / longest);
  const vp = page.getViewport({ scale });

  const pageCanvas = document.createElement("canvas");
  pageCanvas.width = Math.max(1, Math.floor(vp.width));
  pageCanvas.height = Math.max(1, Math.floor(vp.height));

  const pageCtx = pageCanvas.getContext("2d", { willReadFrequently: true });
  if (!pageCtx) return [];

  const captured: CapturedWordGraphic[] = [];

  try {
    pageCtx.fillStyle = "#FFFFFF";
    pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    await page.render({ canvasContext: pageCtx, viewport: vp }).promise;

    for (const reg of regions) {
      const sx = Math.max(0, Math.floor(reg.x0 * scale));
      const sy = Math.max(0, Math.floor(reg.y0 * scale));
      const sw = Math.min(
        pageCanvas.width - sx,
        Math.max(1, Math.ceil((reg.x1 - reg.x0) * scale))
      );
      const sh = Math.min(
        pageCanvas.height - sy,
        Math.max(1, Math.ceil((reg.y1 - reg.y0) * scale))
      );

      if (sw < 12 || sh < 12) continue;

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = sw;
      cropCanvas.height = sh;

      try {
        const cCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
        if (!cCtx) continue;
        cCtx.fillStyle = "#FFFFFF";
        cCtx.fillRect(0, 0, sw, sh);
        cCtx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

        if (isCanvasMostlyBlank(cropCanvas)) continue;

        const usePng =
          reg.kind === "diagram" ||
          reg.kind === "table-visual" ||
          Math.max(sw, sh) <= 520;
        const { data, format } = await canvasToGraphicBytes(cropCanvas, usePng);
        const { wordWidthPx, wordHeightPx } = computeProportionalWordSize(
          reg.x1 - reg.x0,
          reg.y1 - reg.y0,
          maxPrintableWidthPt,
          maxPrintableHeightPt
        );

        captured.push({
          kind: reg.kind,
          x0: reg.x0,
          y0: reg.y0,
          x1: reg.x1,
          y1: reg.y1,
          data,
          format,
          wordWidthPx,
          wordHeightPx,
          alignment: inferHorizontalAlignment(reg, baseVp.width),
        });
      } finally {
        cropCanvas.width = 0;
        cropCanvas.height = 0;
      }
    }
  } finally {
    pageCanvas.width = 0;
    pageCanvas.height = 0;
  }

  return captured;
}

/**
 * Renders an entire complex/visual PDF page at crisp high resolution (240 DPI, lossless PNG
 * when text/diagrams are present) sized precisely to fit the Word page's printable box
 * without clipping, stretching, or causing blank overflow pages.
 */
export async function renderFullPageForWord(
  page: PDFPageProxy,
  printableWidthPt: number,
  printableHeightPt: number,
  preferLosslessPng = true
): Promise<CapturedWordGraphic | null> {
  const baseVp = page.getViewport({ scale: 1 });
  const longest = Math.max(baseVp.width, baseVp.height, 1);
  const scale = Math.min(FULL_PAGE_RENDER_DPI / 72, MAX_RENDER_SIDE_PX / longest);
  const vp = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(vp.width));
  canvas.height = Math.max(1, Math.floor(vp.height));

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;

    if (isCanvasMostlyBlank(canvas)) return null;

    const { data, format } = await canvasToGraphicBytes(canvas, preferLosslessPng);
    // Fit exact page ratio inside printable box with a 3px safety buffer against overflow
    const safeW = Math.max(48, printableWidthPt * (96 / 72) - 4);
    const safeH = Math.max(48, printableHeightPt * (96 / 72) - 4);
    const aspect = baseVp.width / Math.max(1, baseVp.height);

    let wordWidthPx = safeW;
    let wordHeightPx = wordWidthPx / aspect;
    if (wordHeightPx > safeH) {
      wordHeightPx = safeH;
      wordWidthPx = wordHeightPx * aspect;
    }

    return {
      kind: "full-page",
      x0: 0,
      y0: 0,
      x1: baseVp.width,
      y1: baseVp.height,
      data,
      format,
      wordWidthPx: Math.max(32, Math.floor(wordWidthPx)),
      wordHeightPx: Math.max(32, Math.floor(wordHeightPx)),
      alignment: "center",
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
