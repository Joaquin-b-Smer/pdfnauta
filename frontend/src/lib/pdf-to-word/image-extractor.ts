"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type { BoundingBox, VectorGridRegion } from "@/lib/pdf-to-excel/types";

type Mat6 = [number, number, number, number, number, number];

export interface DetectedGraphicBox extends BoundingBox {
  kind: "image" | "diagram";
  areaRatio: number;
}

export interface CapturedWordGraphic {
  kind: "image" | "diagram";
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  data: Uint8Array;
  format: "png" | "jpg";
  /** Target width/height in Word 96-DPI pixels preserving exact original aspect ratio */
  wordWidthPx: number;
  wordHeightPx: number;
  alignment: "left" | "center" | "right";
}

const MAX_WORD_IMG_WIDTH_PX = 590; // ~6.15 inches inside 0.75 in margins
const MAX_WORD_IMG_HEIGHT_PX = 740; // ~7.7 inches max per image
const RENDER_DPI = 170;
const MAX_RENDER_SIDE_PX = 2400;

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
 * without ever stretching or deforming the image.
 */
export function computeProportionalWordSize(
  widthPt: number,
  heightPt: number
): { wordWidthPx: number; wordHeightPx: number } {
  const safeW = Math.max(1, widthPt);
  const safeH = Math.max(1, heightPt);
  const natW = safeW * (96 / 72);
  const natH = safeH * (96 / 72);
  const scale = Math.min(
    1,
    MAX_WORD_IMG_WIDTH_PX / natW,
    MAX_WORD_IMG_HEIGHT_PX / natH
  );
  return {
    wordWidthPx: Math.max(24, Math.round(natW * scale)),
    wordHeightPx: Math.max(24, Math.round(natH * scale)),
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
 * Inspects a PDF page operator list to detect:
 * 1. Embedded raster images (JPEG, PNG, masks, inline images) with exact bounds.
 * 2. Clustered vector diagrams / illustrations (curves, arrows, shapes outside tables).
 */
export async function detectPageGraphicRegions(
  page: PDFPageProxy,
  tableGridRegions: VectorGridRegion[]
): Promise<DetectedGraphicBox[]> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const vp = page.getViewport({ scale: 1 });
  const pageW = Math.max(1, vp.width);
  const pageH = Math.max(1, vp.height);
  const pageArea = pageW * pageH;

  const rawImages: DetectedGraphicBox[] = [];
  const vectorPathBoxes: BoundingBox[] = [];

  try {
    const opList = await page.getOperatorList();
    let ctm: Mat6 = [1, 0, 0, 1, 0, 0];
    const stack: Mat6[] = [];
    const maxOps = Math.min(opList.fnArray.length, 65_000);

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
        fn === OPS.paintImageMaskXObject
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

        if (w >= 28 && h >= 24) {
          rawImages.push({
            kind: "image",
            x0,
            y0,
            x1,
            y1,
            areaRatio: Math.min(1, (w * h) / pageArea),
          });
        }
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const subOps: number[] = args[0] || [];
        const coords: number[] = args[1] || [];
        let ci = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let nonAxis = false;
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
            if (Math.abs(nx - cx) > 3 && Math.abs(ny - cy) > 3) nonAxis = true;
            includePt(nx, ny);
            cx = nx;
            cy = ny;
          } else if (op === OPS.curveTo) {
            nonAxis = true;
            includePt(coords[ci++], coords[ci++]);
            includePt(coords[ci++], coords[ci++]);
            cx = coords[ci++];
            cy = coords[ci++];
            includePt(cx, cy);
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            nonAxis = true;
            includePt(coords[ci++], coords[ci++]);
            cx = coords[ci++];
            cy = coords[ci++];
            includePt(cx, cy);
          } else if (op === OPS.rectangle) {
            const rx = coords[ci++];
            const ry = coords[ci++];
            const rw = coords[ci++];
            const rh = coords[ci++];
            includePt(rx, ry);
            includePt(rx + rw, ry + rh);
          }
        }

        if (nonAxis && Number.isFinite(minX)) {
          const box: BoundingBox = {
            x0: Math.max(0, minX),
            y0: Math.max(0, minY),
            x1: Math.min(pageW, maxX),
            y1: Math.min(pageH, maxY),
          };
          const bw = box.x1 - box.x0;
          const bh = box.y1 - box.y0;
          const insideTable = tableGridRegions.some((tg) => overlapRatio(box, tg) >= 0.5);
          if (!insideTable && bw >= 6 && bh >= 6 && bw * bh < pageArea * 0.85) {
            vectorPathBoxes.push(box);
          }
        }
      }
    }
  } catch {
    return [];
  }

  // Deduplicate overlapping raster images (e.g., alpha mask painted over image)
  const dedupImages: DetectedGraphicBox[] = [];
  for (const img of [...rawImages].sort((a, b) => b.areaRatio - a.areaRatio)) {
    const covered = dedupImages.some((ex) => overlapRatio(img, ex) >= 0.8);
    if (!covered) dedupImages.push(img);
  }

  // Cluster non-axis vector paths into contiguous diagram/illustration regions
  const diagrams: DetectedGraphicBox[] = [];
  if (vectorPathBoxes.length >= 12) {
    const visited = new Array(vectorPathBoxes.length).fill(false);
    const pad = 18;

    for (let i = 0; i < vectorPathBoxes.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const queue = [i];
      let count = 0;
      let x0 = vectorPathBoxes[i].x0;
      let y0 = vectorPathBoxes[i].y0;
      let x1 = vectorPathBoxes[i].x1;
      let y1 = vectorPathBoxes[i].y1;

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const curr = vectorPathBoxes[idx];
        count++;
        x0 = Math.min(x0, curr.x0);
        y0 = Math.min(y0, curr.y0);
        x1 = Math.max(x1, curr.x1);
        y1 = Math.max(y1, curr.y1);

        for (let j = 0; j < vectorPathBoxes.length; j++) {
          if (!visited[j] && boxesOverlap(curr, vectorPathBoxes[j], pad)) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }

      const w = x1 - x0;
      const h = y1 - y0;
      const candidate: DetectedGraphicBox = {
        kind: "diagram",
        x0: Math.max(0, x0 - 6),
        y0: Math.max(0, y0 - 6),
        x1: Math.min(pageW, x1 + 6),
        y1: Math.min(pageH, y1 + 6),
        areaRatio: Math.min(1, (w * h) / pageArea),
      };

      const alreadyCoveredByImage = dedupImages.some(
        (img) => overlapRatio(candidate, img) >= 0.65
      );
      if (count >= 12 && w >= 85 && h >= 65 && !alreadyCoveredByImage) {
        diagrams.push(candidate);
      }
    }
  }

  return [...dedupImages, ...diagrams].sort((a, b) => a.y0 - b.y0);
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

  return sampled === 0 || differing / sampled < 0.008;
}

async function canvasToGraphicBytes(
  canvas: HTMLCanvasElement,
  kind: "image" | "diagram"
): Promise<{ data: Uint8Array; format: "png" | "jpg" }> {
  // Diagrams and compact figures stay razor-sharp as PNG; large photos use high-quality JPEG
  const usePng = kind === "diagram" || Math.max(canvas.width, canvas.height) <= 450;
  const mime = usePng ? "image/png" : "image/jpeg";
  const quality = usePng ? undefined : 0.88;

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("No se pudo codificar la imagen"))),
      mime,
      quality
    );
  });

  return {
    data: new Uint8Array(await blob.arrayBuffer()),
    format: usePng ? "png" : "jpg",
  };
}

/**
 * Renders the PDF page once at crisp resolution and crops every detected image or
 * vector diagram region cleanly with exact aspect ratio preserved.
 */
export async function captureGraphicRegionsFromPage(
  page: PDFPageProxy,
  regions: DetectedGraphicBox[]
): Promise<CapturedWordGraphic[]> {
  if (regions.length === 0) return [];

  const baseVp = page.getViewport({ scale: 1 });
  const longest = Math.max(baseVp.width, baseVp.height, 1);
  const scale = Math.min(RENDER_DPI / 72, MAX_RENDER_SIDE_PX / longest);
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

      if (sw < 16 || sh < 16) continue;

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

        const { data, format } = await canvasToGraphicBytes(cropCanvas, reg.kind);
        const { wordWidthPx, wordHeightPx } = computeProportionalWordSize(
          reg.x1 - reg.x0,
          reg.y1 - reg.y0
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
 * Captures an entire page (e.g. a full-page technical illustration or photograph)
 * as a clean proportional graphic ready to embed in DOCX.
 */
export async function captureFullPageAsGraphic(
  page: PDFPageProxy,
  kind: "image" | "diagram" = "diagram"
): Promise<CapturedWordGraphic | null> {
  const vp = page.getViewport({ scale: 1 });
  const results = await captureGraphicRegionsFromPage(page, [
    {
      kind,
      x0: 0,
      y0: 0,
      x1: vp.width,
      y1: vp.height,
      areaRatio: 1,
    },
  ]);
  return results[0] ?? null;
}
