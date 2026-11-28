"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type { BoundingBox, PdfToken, VectorGridRegion } from "@/lib/pdf-to-excel/types";
import type { OperatorComplexityStats } from "@/lib/pdf-to-word/page-classifier";
import type {
  CapturedWordGraphic,
  DetectedGraphicBox,
  FilledColorRect,
} from "@/lib/pdf-to-word/types";

type Mat6 = [number, number, number, number, number, number];

interface GraphicsState {
  ctm: Mat6;
  fillHex: string;
  fillChromatic: boolean;
}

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

function toHexByte(v: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(v)));
  return clamped.toString(16).padStart(2, "0").toUpperCase();
}

function rgbToFillInfo(rIn: number, gIn: number, bIn: number): { hex: string; chromatic: boolean } {
  // Handle both 0..1 float inputs and 0..255 byte inputs cleanly
  const scale = rIn <= 1 && gIn <= 1 && bIn <= 1 && (rIn > 0 || gIn > 0 || bIn > 0) ? 255 : 1;
  const r = Math.max(0, Math.min(255, Math.round(rIn * scale)));
  const g = Math.max(0, Math.min(255, Math.round(gIn * scale)));
  const b = Math.max(0, Math.min(255, Math.round(bIn * scale)));
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return {
    hex: `${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`,
    chromatic: max - min >= 22,
  };
}

function parseRgbArgs(args: unknown): { hex: string; chromatic: boolean } | null {
  if (!args) return null;
  if (Array.isArray(args) && args.length === 1 && typeof args[0] === "string") {
    const hexMatch = args[0].replace("#", "").trim();
    if (/^[0-9a-fA-F]{6}$/.test(hexMatch)) {
      const r = parseInt(hexMatch.slice(0, 2), 16);
      const g = parseInt(hexMatch.slice(2, 4), 16);
      const b = parseInt(hexMatch.slice(4, 6), 16);
      return rgbToFillInfo(r, g, b);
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
    return rgbToFillInfo(Number(arr[0]), Number(arr[1]), Number(arr[2]));
  }
  return null;
}

function isNearWhiteHex(hex: string): boolean {
  if (hex.length !== 6) return true;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return r >= 248 && g >= 248 && b >= 248;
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
 * Single-pass inspection of a PDF page's operator list returning:
 * 1. Exact complexity stats for the page classifier.
 * 2. Deduplicated & composition-merged graphic regions:
 *    - Embedded raster images
 *    - Vector diagrams (curves, polygons, arrows)
 *    - Vector charts (bar charts, column charts, colored shapes + axes outside tables!)
 * 3. All filled non-white rectangles (`filledRects`) so table reconstruction preserves
 *    real `<w:shd>` background shading on headers, totals rows, and highlighted cells!
 */
export async function inspectPageGraphicsAndOperators(
  page: PDFPageProxy,
  tableGridRegions: VectorGridRegion[]
): Promise<{
  opStats: OperatorComplexityStats;
  graphics: DetectedGraphicBox[];
  filledRects: FilledColorRect[];
}> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const vp = page.getViewport({ scale: 1 });
  const pageW = Math.max(1, vp.width);
  const pageH = Math.max(1, vp.height);
  const pageArea = pageW * pageH;

  const rawImageBoxes: BoundingBox[] = [];
  const vectorGraphicBoxes: BoundingBox[] = [];
  const filledRects: FilledColorRect[] = [];
  const nonTableLineBoxes: BoundingBox[] = [];
  let curvePathCount = 0;
  let diagonalPathCount = 0;
  let hLineCount = 0;
  let vLineCount = 0;
  let rectCount = 0;

  try {
    const opList = await page.getOperatorList();
    let state: GraphicsState = {
      ctm: [1, 0, 0, 1, 0, 0],
      fillHex: "000000",
      fillChromatic: false,
    };
    const stack: GraphicsState[] = [];
    const maxOps = Math.min(opList.fnArray.length, 80_000);

    for (let i = 0; i < maxOps; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push({
          ctm: [...state.ctm] as Mat6,
          fillHex: state.fillHex,
          fillChromatic: state.fillChromatic,
        });
      } else if (fn === OPS.restore) {
        state = stack.pop() || {
          ctm: [1, 0, 0, 1, 0, 0],
          fillHex: "000000",
          fillChromatic: false,
        };
      } else if (fn === OPS.paintFormXObjectBegin) {
        stack.push({
          ctm: [...state.ctm] as Mat6,
          fillHex: state.fillHex,
          fillChromatic: state.fillChromatic,
        });
        const m = Array.isArray(args) && Array.isArray(args[0]) ? args[0] : null;
        if (m && m.length >= 6) {
          state.ctm = multiplyMatrix(state.ctm, [
            Number(m[0]),
            Number(m[1]),
            Number(m[2]),
            Number(m[3]),
            Number(m[4]),
            Number(m[5]),
          ]);
        }
      } else if (fn === OPS.paintFormXObjectEnd) {
        state = stack.pop() || {
          ctm: [1, 0, 0, 1, 0, 0],
          fillHex: "000000",
          fillChromatic: false,
        };
      } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
        state.ctm = multiplyMatrix(state.ctm, [
          Number(args[0]),
          Number(args[1]),
          Number(args[2]),
          Number(args[3]),
          Number(args[4]),
          Number(args[5]),
        ]);
      } else if (fn === OPS.setFillRGBColor) {
        const parsed = parseRgbArgs(args);
        if (parsed) {
          state.fillHex = parsed.hex;
          state.fillChromatic = parsed.chromatic;
        }
      } else if (fn === OPS.setFillGray && Array.isArray(args) && args.length >= 1) {
        const gVal = Number(args[0]);
        const byte = gVal <= 1 ? Math.round(gVal * 255) : Math.round(gVal);
        const h = toHexByte(byte);
        state.fillHex = `${h}${h}${h}`;
        state.fillChromatic = false;
      } else if (fn === OPS.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
        const c = Number(args[0]);
        const m = Number(args[1]);
        const y = Number(args[2]);
        const k = Number(args[3]);
        const r = 255 * (1 - c) * (1 - k);
        const g = 255 * (1 - m) * (1 - k);
        const b = 255 * (1 - y) * (1 - k);
        const info = rgbToFillInfo(r, g, b);
        state.fillHex = info.hex;
        state.fillChromatic = info.chromatic;
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintInlineImageXObject ||
        fn === OPS.paintImageMaskXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const corners = [
          applyPoint(state.ctm, 0, 0),
          applyPoint(state.ctm, 1, 0),
          applyPoint(state.ctm, 0, 1),
          applyPoint(state.ctm, 1, 1),
        ];
        const xs = corners.map((c) => c[0]);
        const ys = corners.map((c) => pageH - c[1]);
        const x0 = Math.max(0, Math.min(...xs));
        const y0 = Math.max(0, Math.min(...ys));
        const x1 = Math.min(pageW, Math.max(...xs));
        const y1 = Math.min(pageH, Math.max(...ys));
        const w = x1 - x0;
        const h = y1 - y0;

        if (w >= 14 && h >= 14) {
          rawImageBoxes.push({ x0, y0, x1, y1 });
        }
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const nextFn = i + 1 < maxOps ? opList.fnArray[i + 1] : -1;
        const isFilled =
          nextFn === OPS.fill ||
          nextFn === OPS.eoFill ||
          nextFn === OPS.fillStroke ||
          nextFn === OPS.eoFillStroke ||
          nextFn === OPS.closeFillStroke ||
          nextFn === OPS.closeEOFillStroke;
        const isStroked =
          nextFn === OPS.stroke ||
          nextFn === OPS.closeStroke ||
          nextFn === OPS.fillStroke ||
          nextFn === OPS.eoFillStroke ||
          nextFn === OPS.closeFillStroke ||
          nextFn === OPS.closeEOFillStroke;

        const subOps: number[] = args[0] || [];
        const coords: number[] = args[1] || [];
        let ci = 0;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let hasCurve = false;
        let hasDiag = false;
        let pathHLines = 0;
        let pathVLines = 0;
        let cx = 0;
        let cy = 0;

        const includePt = (px: number, pyPdf: number) => {
          const [tx, tyPdf] = applyPoint(state.ctm, px, pyPdf);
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
            const [ax, ay] = applyPoint(state.ctm, cx, cy);
            const [bx, by] = applyPoint(state.ctm, nx, ny);
            const dx = Math.abs(bx - ax);
            const dy = Math.abs(by - ay);
            if (dx > 8 && dy <= 1.5) {
              hLineCount++;
              pathHLines++;
            } else if (dy > 8 && dx <= 1.5) {
              vLineCount++;
              pathVLines++;
            } else if (dx > 3 && dy > 3) {
              hasDiag = true;
            }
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
            const [ax, ay] = applyPoint(state.ctm, rx, ry);
            const [bx, by] = applyPoint(state.ctm, rx + rw, ry + rh);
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

        if (Number.isFinite(minX)) {
          const box: BoundingBox = {
            x0: Math.max(0, minX),
            y0: Math.max(0, minY),
            x1: Math.min(pageW, maxX),
            y1: Math.min(pageH, maxY),
          };
          const bw = box.x1 - box.x0;
          const bh = box.y1 - box.y0;
          const boxArea = bw * bh;

          // Record non-white filled shapes (both for table cell <w:shd> and for vector bar charts!)
          if (
            isFilled &&
            bw >= 6 &&
            bh >= 6 &&
            boxArea < pageArea * 0.72 &&
            !isNearWhiteHex(state.fillHex)
          ) {
            filledRects.push({
              ...box,
              fillHex: state.fillHex,
              isChromatic: state.fillChromatic,
            });
          }

          if ((hasCurve || hasDiag) && bw >= 3 && bh >= 3 && boxArea < pageArea * 0.85) {
            vectorGraphicBoxes.push(box);
          }

          // Track stroked axis / grid / frame lines outside tables for chart clustering
          if (
            isStroked &&
            (pathHLines > 0 || pathVLines > 0) &&
            (bw >= 24 || bh >= 24) &&
            boxArea < pageArea * 0.72
          ) {
            const insideTable = tableGridRegions.some((tg) => overlapRatio(box, tg) >= 0.45);
            if (!insideTable) {
              nonTableLineBoxes.push(box);
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal: return partial graphic stats
  }

  // 1. Merge overlapping / overlaid raster images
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

  // 2. Detect vector charts (bar charts / colored shapes + axes) & vector diagrams outside tables!
  interface GraphicPrimitive extends BoundingBox {
    kind: "filled-bar" | "curve" | "axis";
    chromatic: boolean;
  }

  const primitives: GraphicPrimitive[] = [];
  for (const fr of filledRects) {
    const insideTable = tableGridRegions.some((tg) => overlapRatio(fr, tg) >= 0.4);
    if (insideTable) continue;
    const bw = fr.x1 - fr.x0;
    const bh = fr.y1 - fr.y0;
    // Skip thin horizontal banner underlines / header strips
    if (bh <= 4 || bw <= 4) continue;
    // Skip wide title banners / callout header bars (e.g. dark header boxes containing editable titles)
    if (bw >= pageW * 0.42 && bh <= 68) continue;
    primitives.push({
      x0: fr.x0,
      y0: fr.y0,
      x1: fr.x1,
      y1: fr.y1,
      kind: "filled-bar",
      chromatic: fr.isChromatic,
    });
  }

  for (const vb of vectorGraphicBoxes) {
    const insideTable = tableGridRegions.some((tg) => overlapRatio(vb, tg) >= 0.5);
    if (!insideTable) {
      primitives.push({
        ...vb,
        kind: "curve",
        chromatic: false,
      });
    }
  }

  for (const lb of nonTableLineBoxes) {
    primitives.push({
      ...lb,
      kind: "axis",
      chromatic: false,
    });
  }

  const diagrams: DetectedGraphicBox[] = [];
  let coloredChartCount = 0;

  if (primitives.length >= 2) {
    const visited = new Array(primitives.length).fill(false);
    const pad = 48; // Bridges spacing between adjacent bars in a bar chart & axes

    for (let i = 0; i < primitives.length; i++) {
      if (visited[i]) continue;
      visited[i] = true;
      const queue = [i];
      let filledCount = 0;
      let chromaticCount = 0;
      let curveCount = 0;
      let axisCount = 0;
      let x0 = primitives[i].x0;
      let y0 = primitives[i].y0;
      let x1 = primitives[i].x1;
      let y1 = primitives[i].y1;

      while (queue.length > 0) {
        const idx = queue.shift()!;
        const curr = primitives[idx];
        if (curr.kind === "filled-bar") {
          filledCount++;
          if (curr.chromatic) chromaticCount++;
        } else if (curr.kind === "curve") {
          curveCount++;
        } else {
          axisCount++;
        }
        x0 = Math.min(x0, curr.x0);
        y0 = Math.min(y0, curr.y0);
        x1 = Math.max(x1, curr.x1);
        y1 = Math.max(y1, curr.y1);

        for (let j = 0; j < primitives.length; j++) {
          if (!visited[j] && boxesOverlap(curr, primitives[j], pad)) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }

      const w = x1 - x0;
      const h = y1 - y0;
      const isVectorChart =
        (filledCount >= 3 && chromaticCount >= 2 && w >= 65 && h >= 48) ||
        (filledCount >= 2 && chromaticCount >= 2 && axisCount >= 1 && w >= 65 && h >= 48);
      const isVectorDiagram = curveCount >= 8 && w >= 42 && h >= 32;

      if (isVectorChart || isVectorDiagram) {
        const candidate: DetectedGraphicBox = {
          kind: "diagram",
          x0: Math.max(0, x0 - 6),
          y0: Math.max(0, y0 - 6),
          x1: Math.min(pageW, x1 + 6),
          y1: Math.min(pageH, y1 + 6),
          areaRatio: Math.min(1, (w * h) / pageArea),
          memberCount: filledCount + curveCount + axisCount,
        };
        const coveredByImage = mergedImages.some(
          (img) => overlapRatio(candidate, img) >= 0.65
        );
        if (!coveredByImage) {
          diagrams.push(candidate);
          if (isVectorChart) coloredChartCount++;
        }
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
      coloredChartCount,
    },
    graphics: [...mergedImages, ...diagrams].sort((a, b) => a.y0 - b.y0),
    filledRects,
  };
}

/**
 * Expands detected vector chart/diagram bounding boxes to cleanly include attached
 * axis ticks, bar values, category labels, and legends so:
 * 1. The cropped PNG shows the complete chart with readable axes/labels (no clipping).
 * 2. Those floating axis/value tokens are excluded from the editable Word text flow.
 * Never absorbs full body paragraphs or section headings outside the chart!
 */
export function expandChartRegionsWithLabels(
  graphics: DetectedGraphicBox[],
  tokens: PdfToken[],
  pageWidth: number,
  pageHeight: number
): DetectedGraphicBox[] {
  if (graphics.length === 0 || tokens.length === 0) return graphics;

  // Group tokens by horizontal line so we never absorb part of a full-width prose sentence or heading
  const lineWidths = new Map<PdfToken, { lineW: number; lineChars: number; maxFs: number }>();
  const lineGroups: PdfToken[][] = [];
  for (const tok of [...tokens].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const yc = (tok.y0 + tok.y1) / 2;
    const match = lineGroups.find((g) => {
      const gyc = (g[0].y0 + g[0].y1) / 2;
      return Math.abs(gyc - yc) <= Math.max(4, tok.fontSize * 0.5);
    });
    if (match) match.push(tok);
    else lineGroups.push([tok]);
  }
  for (const g of lineGroups) {
    const minX = Math.min(...g.map((t) => t.x0));
    const maxX = Math.max(...g.map((t) => t.x1));
    const lineChars = g.reduce((s, t) => s + t.text.trim().length, 0);
    const maxFs = Math.max(...g.map((t) => t.fontSize));
    const info = { lineW: maxX - minX, lineChars, maxFs };
    for (const t of g) lineWidths.set(t, info);
  }

  return graphics.map((g) => {
    if (g.kind !== "diagram" || g.x1 - g.x0 < 60 || g.y1 - g.y0 < 45) return g;

    let x0 = g.x0;
    let y0 = g.y0;
    let x1 = g.x1;
    let y1 = g.y1;

    // Two passes to absorb Y-axis numbers (left), X-axis categories (bottom), and bar values (top)
    for (let pass = 0; pass < 2; pass++) {
      for (const tok of tokens) {
        const text = tok.text.trim();
        if (!text) continue;
        const info = lineWidths.get(tok);
        // Never absorb long prose lines or large section titles
        if (text.length > 26) continue;
        if (info && (info.lineChars > 32 || (info.lineW > pageWidth * 0.5 && info.lineChars > 24))) continue;
        if (info && info.maxFs >= 13.5 && text.length > 10 && tok.y1 < y0 - 6) continue;

        const withinLeftTickBand =
          tok.x1 >= x0 - 44 && tok.x0 <= x1 + 12 && tok.y1 >= y0 - 12 && tok.y0 <= y1 + 12;
        const withinBottomAxisBand =
          tok.x1 >= x0 - 24 && tok.x0 <= x1 + 24 && tok.y0 >= y1 - 8 && tok.y0 <= y1 + 28;
        const withinTopValueBand =
          tok.x1 >= x0 - 12 && tok.x0 <= x1 + 12 && tok.y1 >= y0 - 22 && tok.y1 <= y0 + 8;
        const withinRightLegendBand =
          tok.x0 >= x1 - 6 && tok.x0 <= x1 + 48 && tok.y1 >= y0 - 8 && tok.y0 <= y1 + 8;

        if (
          withinLeftTickBand ||
          withinBottomAxisBand ||
          withinTopValueBand ||
          withinRightLegendBand
        ) {
          x0 = Math.min(x0, tok.x0 - 6);
          y0 = Math.min(y0, tok.y0 - 6);
          x1 = Math.max(x1, tok.x1 + 6);
          y1 = Math.max(y1, tok.y1 + 6);
        }
      }
    }

    const nx0 = Math.max(0, x0 - 4);
    const ny0 = Math.max(0, y0 - 4);
    const nx1 = Math.min(pageWidth, x1 + 4);
    const ny1 = Math.min(pageHeight, y1 + 4);
    return {
      ...g,
      x0: nx0,
      y0: ny0,
      x1: nx1,
      y1: ny1,
      areaRatio: Math.min(1, ((nx1 - nx0) * (ny1 - ny0)) / Math.max(1, pageWidth * pageHeight)),
    };
  });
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
 * vector chart/diagram, or visual table region cleanly with exact aspect ratio preserved.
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
