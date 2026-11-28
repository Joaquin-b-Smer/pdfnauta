"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type {
  HorizontalSegment,
  PageVectorGeometry,
  VectorGridRegion,
  VerticalSegment,
} from "./types";

type Mat6 = [number, number, number, number, number, number];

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

function clusterPositions(values: number[], tolerance: number): number[] {
  if (values.length === 0) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const clusters: { sum: number; count: number; center: number }[] = [];
  for (const v of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(v - last.center) <= tolerance) {
      last.sum += v;
      last.count++;
      last.center = last.sum / last.count;
    } else {
      clusters.push({ sum: v, count: 1, center: v });
    }
  }
  return clusters.map((c) => c.center);
}

function mergeSegments1D(
  segments: Array<{ fixed: number; start: number; end: number }>,
  fixedTol: number,
  gapTol: number
): Array<{ fixed: number; start: number; end: number }> {
  if (segments.length === 0) return [];
  const sorted = [...segments].sort((a, b) =>
    Math.abs(a.fixed - b.fixed) > fixedTol ? a.fixed - b.fixed : a.start - b.start
  );

  const merged: Array<{ fixed: number; start: number; end: number }> = [];
  for (const seg of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.fixed - seg.fixed) <= fixedTol &&
      seg.start <= prev.end + gapTol
    ) {
      prev.end = Math.max(prev.end, seg.end);
      prev.fixed = (prev.fixed + seg.fixed) / 2;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

/**
 * Extracts horizontal and vertical vector lines/rectangles from a PDF page
 * using PDF.js getOperatorList(), tracking the 2D transformation matrix stack.
 */
export async function extractPageVectorGeometry(
  page: PDFPageProxy
): Promise<PageVectorGeometry> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const viewport = page.getViewport({ scale: 1 });
  const pageH = viewport.height;

  const hRaw: Array<{ fixed: number; start: number; end: number }> = [];
  const vRaw: Array<{ fixed: number; start: number; end: number }> = [];

  const addLineSegment = (x1: number, y1Pdf: number, x2: number, y2Pdf: number) => {
    const y1 = pageH - y1Pdf;
    const y2 = pageH - y2Pdf;
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);

    if (dy <= 1.8 && dx >= 14) {
      hRaw.push({
        fixed: (y1 + y2) / 2,
        start: Math.min(x1, x2),
        end: Math.max(x1, x2),
      });
    } else if (dx <= 1.8 && dy >= 10) {
      vRaw.push({
        fixed: (x1 + x2) / 2,
        start: Math.min(y1, y2),
        end: Math.max(y1, y2),
      });
    }
  };

  try {
    const opList = await page.getOperatorList();
    let ctm: Mat6 = [1, 0, 0, 1, 0, 0];
    const stack: Mat6[] = [];

    // Limit operator scan on extremely complex vector illustrations to keep UI responsive
    const maxOps = Math.min(opList.fnArray.length, 60_000);

    for (let i = 0; i < maxOps; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        stack.push([...ctm] as Mat6);
      } else if (fn === OPS.restore) {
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
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const subOps: number[] = args[0] || [];
        const coords: number[] = args[1] || [];
        let cIdx = 0;
        let currX = 0;
        let currY = 0;
        let startX = 0;
        let startY = 0;

        for (let s = 0; s < subOps.length; s++) {
          const op = subOps[s];
          if (op === OPS.moveTo) {
            currX = coords[cIdx++];
            currY = coords[cIdx++];
            startX = currX;
            startY = currY;
          } else if (op === OPS.lineTo) {
            const nx = coords[cIdx++];
            const ny = coords[cIdx++];
            const [ax, ay] = applyPoint(ctm, currX, currY);
            const [bx, by] = applyPoint(ctm, nx, ny);
            addLineSegment(ax, ay, bx, by);
            currX = nx;
            currY = ny;
          } else if (op === OPS.curveTo) {
            cIdx += 4;
            currX = coords[cIdx++];
            currY = coords[cIdx++];
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            cIdx += 2;
            currX = coords[cIdx++];
            currY = coords[cIdx++];
          } else if (op === OPS.closePath) {
            const [ax, ay] = applyPoint(ctm, currX, currY);
            const [bx, by] = applyPoint(ctm, startX, startY);
            addLineSegment(ax, ay, bx, by);
            currX = startX;
            currY = startY;
          } else if (op === OPS.rectangle) {
            const rx = coords[cIdx++];
            const ry = coords[cIdx++];
            const rw = coords[cIdx++];
            const rh = coords[cIdx++];
            const [x1, y1] = applyPoint(ctm, rx, ry);
            const [x2, y2] = applyPoint(ctm, rx + rw, ry);
            const [x3, y3] = applyPoint(ctm, rx + rw, ry + rh);
            const [x4, y4] = applyPoint(ctm, rx, ry + rh);

            // Thin filled rectangles are frequently used by PDFs as table borders/rules
            const absW = Math.hypot(x2 - x1, y2 - y1);
            const absH = Math.hypot(x4 - x1, y4 - y1);
            if (absH <= 3.5 && absW >= 14) {
              addLineSegment(x1, (y1 + y4) / 2, x2, (y2 + y3) / 2);
            } else if (absW <= 3.5 && absH >= 10) {
              addLineSegment((x1 + x2) / 2, y1, (x4 + x3) / 2, y4);
            } else if (absW >= 14 && absH >= 10) {
              addLineSegment(x1, y1, x2, y2);
              addLineSegment(x2, y2, x3, y3);
              addLineSegment(x3, y3, x4, y4);
              addLineSegment(x4, y4, x1, y1);
            }
          }
        }
      }
    }
  } catch {
    return { hSegments: [], vSegments: [], gridRegions: [] };
  }

  const hSegments: HorizontalSegment[] = mergeSegments1D(hRaw, 2.5, 4).map((s) => ({
    y: s.fixed,
    x0: s.start,
    x1: s.end,
  }));

  const vSegments: VerticalSegment[] = mergeSegments1D(vRaw, 2.5, 4).map((s) => ({
    x: s.fixed,
    y0: s.start,
    y1: s.end,
  }));

  const gridRegions = detectVectorGridRegions(hSegments, vSegments);
  return { hSegments, vSegments, gridRegions };
}

/**
 * Finds connected clusters of intersecting horizontal & vertical lines that form
 * true bordered table grids (>= 2 columns and >= 2 rows).
 */
function detectVectorGridRegions(
  hSegments: HorizontalSegment[],
  vSegments: VerticalSegment[]
): VectorGridRegion[] {
  if (hSegments.length < 3 || vSegments.length < 3) return [];

  const tol = 5;
  const hVisited = new Array(hSegments.length).fill(false);
  const vVisited = new Array(vSegments.length).fill(false);
  const regions: VectorGridRegion[] = [];

  const intersects = (h: HorizontalSegment, v: VerticalSegment) =>
    v.x >= h.x0 - tol &&
    v.x <= h.x1 + tol &&
    h.y >= v.y0 - tol &&
    h.y <= v.y1 + tol;

  for (let hi = 0; hi < hSegments.length; hi++) {
    if (hVisited[hi]) continue;

    const compH: HorizontalSegment[] = [];
    const compV: VerticalSegment[] = [];
    const queue: Array<{ type: "h" | "v"; idx: number }> = [{ type: "h", idx: hi }];
    hVisited[hi] = true;

    while (queue.length > 0) {
      const curr = queue.shift()!;
      if (curr.type === "h") {
        const h = hSegments[curr.idx];
        compH.push(h);
        for (let vi = 0; vi < vSegments.length; vi++) {
          if (!vVisited[vi] && intersects(h, vSegments[vi])) {
            vVisited[vi] = true;
            queue.push({ type: "v", idx: vi });
          }
        }
      } else {
        const v = vSegments[curr.idx];
        compV.push(v);
        for (let h2 = 0; h2 < hSegments.length; h2++) {
          if (!hVisited[h2] && intersects(hSegments[h2], v)) {
            hVisited[h2] = true;
            queue.push({ type: "h", idx: h2 });
          }
        }
      }
    }

    if (compH.length >= 3 && compV.length >= 3) {
      const colBounds = clusterPositions(
        compV.map((v) => v.x),
        4
      );
      const rowBounds = clusterPositions(
        compH.map((h) => h.y),
        4
      );

      // Must have at least 2 columns (3 vertical lines) and 2 rows (3 horizontal lines)
      if (colBounds.length >= 3 && rowBounds.length >= 3) {
        const width = colBounds[colBounds.length - 1] - colBounds[0];
        const height = rowBounds[rowBounds.length - 1] - rowBounds[0];
        if (width >= 60 && height >= 24) {
          regions.push({
            x0: colBounds[0],
            y0: rowBounds[0],
            x1: colBounds[colBounds.length - 1],
            y1: rowBounds[rowBounds.length - 1],
            colBounds,
            rowBounds,
            hSegments: compH,
            vSegments: compV,
          });
        }
      }
    }
  }

  regions.sort((a, b) => a.y0 - b.y0);
  return regions;
}
