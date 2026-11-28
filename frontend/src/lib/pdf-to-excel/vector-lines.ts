"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type {
  EmbeddedImageBox,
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
 * Extracts horizontal/vertical vector lines, ruled table regions (both full grids
 * and header-guided segmented-rule tables), embedded image bounding boxes, and
 * non-axis vector path counts (to detect diagrams/illustrations) using PDF.js.
 */
export async function extractPageVectorGeometry(
  page: PDFPageProxy
): Promise<PageVectorGeometry> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const viewport = page.getViewport({ scale: 1 });
  const pageW = Math.max(1, viewport.width);
  const pageH = Math.max(1, viewport.height);
  const pageArea = pageW * pageH;

  const hRaw: Array<{ fixed: number; start: number; end: number }> = [];
  const vRaw: Array<{ fixed: number; start: number; end: number }> = [];
  const rawImageBoxes: EmbeddedImageBox[] = [];
  let nonAxisPathCount = 0;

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
    } else if (dx >= 8 && dy >= 8) {
      nonAxisPathCount++;
    }
  };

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
        // Unit square (0,0)-(1,1) transformed by CTM gives exact image bounds in PDF space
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

        // Ignore tiny decorative icons/bullets (< 45x30 pt)
        if (w >= 45 && h >= 30) {
          rawImageBoxes.push({
            id: `img-${rawImageBoxes.length}`,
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
            nonAxisPathCount++;
            cIdx += 4;
            currX = coords[cIdx++];
            currY = coords[cIdx++];
          } else if (op === OPS.curveTo2 || op === OPS.curveTo3) {
            nonAxisPathCount++;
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
    return {
      hSegments: [],
      vSegments: [],
      gridRegions: [],
      embeddedImages: [],
      nonAxisPathCount: 0,
    };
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

  const embeddedImages = deduplicateImageBoxes(rawImageBoxes);
  const gridRegions = detectVectorGridRegions(hSegments, vSegments, hRaw);

  return {
    hSegments,
    vSegments,
    gridRegions,
    embeddedImages,
    nonAxisPathCount,
  };
}

function deduplicateImageBoxes(boxes: EmbeddedImageBox[]): EmbeddedImageBox[] {
  if (boxes.length <= 1) return boxes;
  const sorted = [...boxes].sort((a, b) => b.areaRatio - a.areaRatio);
  const kept: EmbeddedImageBox[] = [];

  for (const box of sorted) {
    const duplicate = kept.some((existing) => {
      const ix = Math.max(0, Math.min(existing.x1, box.x1) - Math.max(existing.x0, box.x0));
      const iy = Math.max(0, Math.min(existing.y1, box.y1) - Math.max(existing.y0, box.y0));
      const inter = ix * iy;
      const boxArea = Math.max(1, (box.x1 - box.x0) * (box.y1 - box.y0));
      return inter / boxArea >= 0.85;
    });
    if (!duplicate) kept.push(box);
  }
  return kept.sort((a, b) => a.y0 - b.y0);
}

/**
 * Detects BOTH:
 * 1. Full vector grids (intersecting horizontal & vertical lines across all rows)
 * 2. Header-guided vector tables where vertical dividers frame the header band
 *    (e.g. industrial parts manuals / invoices) and horizontal rules define the
 *    rows directly beneath those exact column boundaries!
 */
function detectVectorGridRegions(
  hSegments: HorizontalSegment[],
  vSegments: VerticalSegment[],
  hRawUnmerged: Array<{ fixed: number; start: number; end: number }>
): VectorGridRegion[] {
  if (hSegments.length < 2 || vSegments.length < 3) return [];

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

    if (compV.length < 3) continue;

    const colBounds = clusterPositions(
      compV.map((v) => v.x),
      4
    );
    if (colBounds.length < 3) continue;

    const gridX0 = colBounds[0];
    const gridX1 = colBounds[colBounds.length - 1];
    const gridW = gridX1 - gridX0;
    if (gridW < 60) continue;

    let rowBounds = clusterPositions(
      compH.map((h) => h.y),
      4
    );

    // Full grid case (>= 3 horizontal lines already connected to vertical dividers)
    if (rowBounds.length >= 3) {
      const height = rowBounds[rowBounds.length - 1] - rowBounds[0];
      if (height >= 24) {
        regions.push({
          x0: gridX0,
          y0: rowBounds[0],
          x1: gridX1,
          y1: rowBounds[rowBounds.length - 1],
          colBounds,
          rowBounds,
          hSegments: compH,
          vSegments: compV,
          headerGuided: false,
        });
      }
      continue;
    }

    // Header-guided case: vertical dividers frame a boxed header band (1–2 horizontal lines),
    // and horizontal rules directly below span the same X range (e.g. TSC-RS-120 Page 3!)
    const headerY0 = Math.min(...compV.map((v) => v.y0), ...compH.map((h) => h.y));
    const headerY1 = Math.max(...compV.map((v) => v.y1), ...compH.map((h) => h.y));
    const headerH = headerY1 - headerY0;

    if (headerH >= 12 && headerH <= 90) {
      // Gather horizontal rules below the header that lie within [gridX0..gridX1]
      const belowYs: number[] = [];
      for (const h of hSegments) {
        if (h.y > headerY1 - 2) {
          const overlap = Math.min(h.x1, gridX1) - Math.max(h.x0, gridX0);
          if (overlap >= gridW * 0.55) {
            belowYs.push(h.y);
          }
        }
      }

      // Also check unmerged per-column horizontal cell rules (e.g. separate underlines per column)
      if (belowYs.length < 2) {
        const yBins = new Map<number, number>();
        for (const hr of hRawUnmerged) {
          if (hr.fixed > headerY1 - 2 && hr.start >= gridX0 - 8 && hr.end <= gridX1 + 8) {
            const key = Math.round(hr.fixed / 3) * 3;
            yBins.set(key, (yBins.get(key) || 0) + (hr.end - hr.start));
          }
        }
        for (const [yKey, totalSpan] of yBins.entries()) {
          if (totalSpan >= gridW * 0.5) belowYs.push(yKey);
        }
      }

      const clusteredBelow = clusterPositions(belowYs, 6);
      // Keep contiguous row bands (stop if a huge vertical gap > 65 pt separates unrelated footer rules)
      const extendedRows: number[] = [headerY0, headerY1];
      let prevY = headerY1;
      for (const y of clusteredBelow) {
        if (y <= headerY1 + 5) continue;
        if (y - prevY > 65) break;
        extendedRows.push(y);
        prevY = y;
      }

      if (extendedRows.length >= 4) {
        regions.push({
          x0: gridX0,
          y0: extendedRows[0],
          x1: gridX1,
          y1: extendedRows[extendedRows.length - 1],
          colBounds,
          rowBounds: extendedRows,
          hSegments: compH,
          vSegments: compV,
          headerGuided: true,
        });
      }
    }
  }

  regions.sort((a, b) => a.y0 - b.y0);

  // Merge vertically stacked vector grids that share the exact same column boundaries
  // separated only by a small double-line gap (e.g. boxed header y=131..162 + body y=164..780)
  const mergedRegions: VectorGridRegion[] = [];
  for (const reg of regions) {
    const prev = mergedRegions[mergedRegions.length - 1];
    const sameCols =
      prev !== undefined &&
      prev.colBounds.length === reg.colBounds.length &&
      prev.colBounds.every((x, idx) => Math.abs(x - reg.colBounds[idx]) <= 8);
    const smallVertGap = prev !== undefined && reg.y0 - prev.y1 >= -4 && reg.y0 - prev.y1 <= 14;

    if (prev && sameCols && smallVertGap) {
      prev.x0 = Math.min(prev.x0, reg.x0);
      prev.x1 = Math.max(prev.x1, reg.x1);
      prev.y1 = Math.max(prev.y1, reg.y1);
      prev.colBounds = prev.colBounds.map((x, idx) => (x + reg.colBounds[idx]) / 2);
      prev.rowBounds = clusterPositions([...prev.rowBounds, ...reg.rowBounds], 4);
      prev.hSegments = [...prev.hSegments, ...reg.hSegments];
      prev.vSegments = [...prev.vSegments, ...reg.vSegments];
      prev.headerGuided = Boolean(prev.headerGuided && reg.headerGuided);
    } else {
      mergedRegions.push(reg);
    }
  }

  return mergedRegions;
}
