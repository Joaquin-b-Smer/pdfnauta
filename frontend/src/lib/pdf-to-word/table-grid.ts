"use client";

import type { PDFPageProxy } from "pdfjs-dist";
import { getPdfJs } from "@/lib/pdf-client";
import type {
  HorizontalSegment,
  VectorGridRegion,
  VerticalSegment,
} from "@/lib/pdf-to-excel/types";
import {
  coalesceStyledRuns,
  healNarrowColumnWrappedText,
} from "@/lib/pdf-to-word/text-layout";
import type {
  CellAlignment,
  FilledColorRect,
  StyledPdfToken,
  StyledTextRun,
} from "@/lib/pdf-to-word/types";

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
 * Extracts horizontal/vertical ruled table grids specifically tuned for Word reconstruction:
 * - Recognizes both stroked lines AND thin border rectangles (Google Docs / LibreOffice / Word PDFs).
 * - Bridges per-row vertical stroke gaps (5–12pt) so adjacent table rows stay unified as ONE grid.
 * - Merges vertically stacked table bands sharing identical column X-boundaries across page-break
 *   header gaps (up to 32pt), keeping repeated header boxes unified with their data rows!
 * - Supports tall multi-line headers (> 90pt) and single-row standalone header grids.
 */
export async function detectWordVectorGrids(page: PDFPageProxy): Promise<{
  hSegments: HorizontalSegment[];
  vSegments: VerticalSegment[];
  gridRegions: VectorGridRegion[];
}> {
  const pdfjs = await getPdfJs();
  const OPS = pdfjs.OPS;
  const vp = page.getViewport({ scale: 1 });
  const pageH = Math.max(1, vp.height);

  const hRaw: Array<{ fixed: number; start: number; end: number }> = [];
  const vRaw: Array<{ fixed: number; start: number; end: number }> = [];

  const addLineSegment = (x1: number, y1Pdf: number, x2: number, y2Pdf: number) => {
    const y1 = pageH - y1Pdf;
    const y2 = pageH - y2Pdf;
    const dx = Math.abs(x2 - x1);
    const dy = Math.abs(y2 - y1);

    if (dy <= 1.8 && dx >= 12) {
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
      } else if (fn === OPS.constructPath && Array.isArray(args) && args.length >= 2) {
        const nextFn = i + 1 < maxOps ? opList.fnArray[i + 1] : -1;
        const isStroked =
          nextFn === OPS.stroke ||
          nextFn === OPS.closeStroke ||
          nextFn === OPS.fillStroke ||
          nextFn === OPS.eoFillStroke ||
          nextFn === OPS.closeFillStroke ||
          nextFn === OPS.closeEOFillStroke;

        const subOps: number[] = args[0] || [];
        const coords: number[] = args[1] || [];
        let cIdx = 0;
        let currX = 0;
        let currY = 0;
        let startX = 0;
        let startY = 0;
        const polySegs: Array<[number, number, number, number]> = [];
        let pMinX = Infinity;
        let pMaxX = -Infinity;
        let pMinY = Infinity;
        let pMaxY = -Infinity;
        const trackPt = (tx: number, ty: number) => {
          if (tx < pMinX) pMinX = tx;
          if (tx > pMaxX) pMaxX = tx;
          if (ty < pMinY) pMinY = ty;
          if (ty > pMaxY) pMaxY = ty;
        };

        for (let s = 0; s < subOps.length; s++) {
          const op = subOps[s];
          if (op === OPS.moveTo) {
            currX = coords[cIdx++];
            currY = coords[cIdx++];
            startX = currX;
            startY = currY;
            const [ax, ay] = applyPoint(ctm, currX, currY);
            trackPt(ax, ay);
          } else if (op === OPS.lineTo) {
            const nx = coords[cIdx++];
            const ny = coords[cIdx++];
            const [ax, ay] = applyPoint(ctm, currX, currY);
            const [bx, by] = applyPoint(ctm, nx, ny);
            trackPt(ax, ay);
            trackPt(bx, by);
            polySegs.push([ax, ay, bx, by]);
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
            polySegs.push([ax, ay, bx, by]);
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
            if (absH <= 3.5 && absW >= 12) {
              // Thin horizontal border bar (stroked or filled)
              addLineSegment(x1, (y1 + y4) / 2, x2, (y2 + y3) / 2);
            } else if (absW <= 3.5 && absH >= 10) {
              // Thin vertical border bar (stroked or filled)
              addLineSegment((x1 + x2) / 2, y1, (x4 + x3) / 2, y4);
            } else if (isStroked && absW >= 12 && absH >= 10) {
              // Only count full cell boxes if they are actually STROKED borders,
              // NEVER filled shading/highlight rectangles!
              addLineSegment(x1, y1, x2, y2);
              addLineSegment(x2, y2, x3, y3);
              addLineSegment(x3, y3, x4, y4);
              addLineSegment(x4, y4, x1, y1);
            }
          }
        }

        if (polySegs.length > 0 && Number.isFinite(pMinX)) {
          const polyW = pMaxX - pMinX;
          const polyH = pMaxY - pMinY;
          if (isStroked) {
            for (const [ax, ay, bx, by] of polySegs) {
              addLineSegment(ax, ay, bx, by);
            }
          } else if (polyH <= 3.5 && polyW >= 12) {
            // Thin filled horizontal rule drawn with moveTo/lineTo
            addLineSegment(pMinX, (pMinY + pMaxY) / 2, pMaxX, (pMinY + pMaxY) / 2);
          } else if (polyW <= 3.5 && polyH >= 10) {
            // Thin filled vertical rule drawn with moveTo/lineTo
            addLineSegment((pMinX + pMaxX) / 2, pMinY, (pMinX + pMaxX) / 2, pMaxY);
          }
          // Thick non-stroked filled polygons (e.g. bar chart bars or table cell shading)
          // are NEVER treated as table grid lines!
        }
      }
    }
  } catch {
    return { hSegments: [], vSegments: [], gridRegions: [] };
  }

  // Merge collinear border segments bridging per-row PDF stroke gaps (up to 10pt H / 12pt V)
  const hSegments: HorizontalSegment[] = mergeSegments1D(hRaw, 2.5, 10).map((s) => ({
    y: s.fixed,
    x0: s.start,
    x1: s.end,
  }));
  const vSegments: VerticalSegment[] = mergeSegments1D(vRaw, 2.5, 12).map((s) => ({
    x: s.fixed,
    y0: s.start,
    y1: s.end,
  }));

  if (hSegments.length < 2 || vSegments.length < 3) {
    return { hSegments, vSegments, gridRegions: [] };
  }

  // Connected components with generous 8pt corner tolerance (handles 5pt cell-border inset offsets)
  const tol = 8;
  const hVisited = new Array(hSegments.length).fill(false);
  const vVisited = new Array(vSegments.length).fill(false);
  const rawRegions: VectorGridRegion[] = [];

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
    const colBounds = clusterPositions(compV.map((v) => v.x), 5);
    if (colBounds.length < 3) continue;

    const gridX0 = colBounds[0];
    const gridX1 = colBounds[colBounds.length - 1];
    const gridW = gridX1 - gridX0;
    if (gridW < 60) continue;

    // Only accept genuine row dividers whose combined horizontal span at Y covers >= 45% of gridW
    // (prevents short in-cell text underlines from slicing a single table row into two rows!)
    const ySpanBins = new Map<number, number>();
    for (const h of compH) {
      const key = Math.round(h.y / 3) * 3;
      ySpanBins.set(key, (ySpanBins.get(key) ?? 0) + (h.x1 - h.x0));
    }
    const validRowYs = compH
      .filter((h) => (ySpanBins.get(Math.round(h.y / 3) * 3) ?? 0) >= gridW * 0.45)
      .map((h) => h.y);

    const allRowYs = [
      ...validRowYs,
      Math.min(...compV.map((v) => v.y0)),
      Math.max(...compV.map((v) => v.y1)),
    ];
    let rowBounds = clusterPositions(allRowYs, 6);

    // Full or single-row multi-column boxed grid (e.g. repeated header band or full table)
    if (rowBounds.length >= 2) {
      const y0 = rowBounds[0];
      const y1 = rowBounds[rowBounds.length - 1];
      const height = y1 - y0;

      // Header-guided extension if only 1 boxed row (2 Y-lines) but horizontal rules follow below
      if (rowBounds.length === 2 && height >= 12 && height <= 160) {
        const belowYs: number[] = [];
        for (const h of hSegments) {
          if (h.y > y1 + 4) {
            const overlap = Math.min(h.x1, gridX1) - Math.max(h.x0, gridX0);
            if (overlap >= gridW * 0.55) belowYs.push(h.y);
          }
        }
        const clusteredBelow = clusterPositions(belowYs, 6);
        const extended = [y0, y1];
        let prevY = y1;
        for (const cy of clusteredBelow) {
          if (cy - prevY > 75) break;
          extended.push(cy);
          prevY = cy;
        }
        if (extended.length >= 4) {
          rowBounds = extended;
        }
      }

      if (rowBounds[rowBounds.length - 1] - rowBounds[0] >= 16) {
        rawRegions.push({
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
    }
  }

  rawRegions.sort((a, b) => a.y0 - b.y0);

  // CRITICAL: Merge vertically stacked grids that share identical column X boundaries
  // across repeated-header page-break gaps (up to 32pt, e.g. header y=36..147 + body y=161..492)!
  const mergedRegions: VectorGridRegion[] = [];
  for (const reg of rawRegions) {
    const prev = mergedRegions[mergedRegions.length - 1];
    const sameCols =
      prev !== undefined &&
      prev.colBounds.length === reg.colBounds.length &&
      prev.colBounds.every((x, idx) => Math.abs(x - reg.colBounds[idx]) <= 8);
    const bridgeableGap =
      prev !== undefined && reg.y0 <= prev.y1 + 36;

    if (prev && sameCols && bridgeableGap) {
      prev.x0 = Math.min(prev.x0, reg.x0);
      prev.x1 = Math.max(prev.x1, reg.x1);
      prev.y1 = Math.max(prev.y1, reg.y1);
      prev.colBounds = prev.colBounds.map((x, idx) => (x + reg.colBounds[idx]) / 2);
      prev.rowBounds = clusterPositions([...prev.rowBounds, ...reg.rowBounds], 6);
      prev.hSegments = [...prev.hSegments, ...reg.hSegments];
      prev.vSegments = [...prev.vSegments, ...reg.vSegments];
    } else {
      mergedRegions.push(reg);
    }
  }

  return { hSegments, vSegments, gridRegions: mergedRegions };
}

function findCellFillHex(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  filledRects: FilledColorRect[]
): string | undefined {
  if (filledRects.length === 0) return undefined;
  const cellArea = Math.max(1, (x1 - x0) * (y1 - y0));
  let matchedHex: string | undefined;

  for (const fr of filledRects) {
    const ix = Math.max(0, Math.min(x1, fr.x1) - Math.max(x0, fr.x0));
    const iy = Math.max(0, Math.min(y1, fr.y1) - Math.max(y0, fr.y0));
    const cover = (ix * iy) / cellArea;
    if (cover >= 0.4) {
      // Skip near-black fills that might be thick borders rather than cell backgrounds
      const r = parseInt(fr.fillHex.slice(0, 2), 16);
      const g = parseInt(fr.fillHex.slice(2, 4), 16);
      const b = parseInt(fr.fillHex.slice(4, 6), 16);
      if (r < 24 && g < 24 && b < 24 && (fr.x1 - fr.x0 < 8 || fr.y1 - fr.y0 < 8)) {
        continue;
      }
      matchedHex = fr.fillHex;
    }
  }

  return matchedHex;
}

/**
 * Extracts a clean, exact cell-by-cell table directly from a VectorGridRegion's X/Y bounds:
 * - Maps every token strictly by (cx, cy) into its grid cell.
 * - Preserves exact per-cell bold/italic runs AND detects cell background shading (<w:shd>).
 * - Joins multi-line cell text cleanly with spaces and heals narrow-column wrapped words.
 * - Drops phantom empty gap rows.
 * - Preserves ALL grid columns with exact proportional column widths from `colBounds`.
 */
export function extractStructuredTableFromWordGrid(
  region: VectorGridRegion,
  tokens: StyledPdfToken[],
  filledRects: FilledColorRect[] = []
): {
  rows: string[][];
  cellRuns: StyledTextRun[][][];
  cellShading: (string | undefined)[][];
  colWidthsRatio: number[];
  colAlignments: CellAlignment[];
  hasHeader: boolean;
  consumedTokens: StyledPdfToken[];
} {
  const numCols = Math.max(0, region.colBounds.length - 1);
  const numRows = Math.max(0, region.rowBounds.length - 1);
  if (numCols < 2 || numRows < 1) {
    return {
      rows: [],
      cellRuns: [],
      cellShading: [],
      colWidthsRatio: [],
      colAlignments: [],
      hasHeader: false,
      consumedTokens: [],
    };
  }

  const gridTokens: StyledPdfToken[][][] = Array.from({ length: numRows }, () =>
    Array.from({ length: numCols }, () => [])
  );
  const consumedTokens: StyledPdfToken[] = [];

  for (const tok of tokens) {
    const cx = (tok.x0 + tok.x1) / 2;
    const cy = (tok.y0 + tok.y1) / 2;

    if (
      cx < region.x0 - 6 ||
      cx > region.x1 + 6 ||
      cy < region.y0 - 6 ||
      cy > region.y1 + 6
    ) {
      continue;
    }

    let cIdx = -1;
    for (let c = 0; c < numCols; c++) {
      if (cx >= region.colBounds[c] - 2 && cx <= region.colBounds[c + 1] + 2) {
        cIdx = c;
        break;
      }
    }
    if (cIdx === -1) {
      cIdx = cx < region.colBounds[0] ? 0 : numCols - 1;
    }

    let rIdx = -1;
    for (let r = 0; r < numRows; r++) {
      if (cy >= region.rowBounds[r] - 2 && cy <= region.rowBounds[r + 1] + 2) {
        rIdx = r;
        break;
      }
    }
    if (rIdx === -1) {
      rIdx = cy < region.rowBounds[0] ? 0 : numRows - 1;
    }

    gridTokens[rIdx][cIdx].push(tok);
    consumedTokens.push(tok);
  }

  const assembledRows: string[][] = [];
  const assembledCellRuns: StyledTextRun[][][] = [];
  const assembledCellShading: (string | undefined)[][] = [];
  const rowBoldRatios: number[] = [];

  for (let r = 0; r < numRows; r++) {
    const rowCells: string[] = [];
    const rowRuns: StyledTextRun[][] = [];
    const rowShading: (string | undefined)[] = [];
    let boldChars = 0;
    let totalChars = 0;

    const ry0 = region.rowBounds[r];
    const ry1 = region.rowBounds[r + 1];

    for (let c = 0; c < numCols; c++) {
      const cx0 = region.colBounds[c];
      const cx1 = region.colBounds[c + 1];
      rowShading.push(findCellFillHex(cx0, ry0, cx1, ry1, filledRects));

      const cellToks = gridTokens[r][c];
      if (cellToks.length === 0) {
        rowCells.push("");
        rowRuns.push([]);
        continue;
      }

      const sorted = [...cellToks].sort((a, b) => {
        const ya = (a.y0 + a.y1) / 2;
        const yb = (b.y0 + b.y1) / 2;
        if (Math.abs(ya - yb) > Math.max(3, Math.min(a.fontSize, b.fontSize) * 0.45)) {
          return ya - yb;
        }
        return a.x0 - b.x0;
      });

      let text = "";
      let prevTok: StyledPdfToken | null = null;
      const rawRuns: StyledTextRun[] = [];
      let cellBoldChars = 0;
      let cellItalicChars = 0;
      let cellTotalChars = 0;

      for (const t of sorted) {
        const s = t.text.trim();
        if (!s) continue;
        totalChars += s.length;
        cellTotalChars += s.length;
        if (t.isBold) {
          boldChars += s.length;
          cellBoldChars += s.length;
        }
        if (t.isItalic) {
          cellItalicChars += s.length;
        }

        let sep = "";
        if (!prevTok) {
          text = s;
        } else {
          const minFs = Math.min(t.fontSize, prevTok.fontSize);
          const sameLine =
            Math.abs((t.y0 + t.y1) / 2 - (prevTok.y0 + prevTok.y1) / 2) <=
            Math.max(3.5, minFs * 0.5);
          const gap = t.x0 - prevTok.x1;
          const isTightKerningContinuation =
            sameLine &&
            (gap < Math.max(1.2, minFs * 0.2) ||
              (gap <= 2.5 && (/^[.,;:!?)/]/.test(s) || /\/$/.test(text))));
          sep = isTightKerningContinuation ? "" : " ";
          text += sep + s;
        }

        rawRuns.push({
          text: `${sep}${s}`,
          bold: Boolean(t.isBold),
          italic: Boolean(t.isItalic),
        });
        prevTok = t;
      }

      const healed = healNarrowColumnWrappedText(text);
      rowCells.push(healed);

      const coalesced = coalesceStyledRuns(rawRuns);
      // If entire cell shares uniform style, use healed text directly so narrow-column word healing applies to runs too!
      if (coalesced.length <= 1) {
        rowRuns.push([
          {
            text: healed,
            bold: cellTotalChars > 0 && cellBoldChars / cellTotalChars >= 0.6,
            italic: cellTotalChars > 0 && cellItalicChars / cellTotalChars >= 0.6,
          },
        ]);
      } else {
        rowRuns.push(
          coalesced.map((run, idx) => {
            const leadSpace = idx > 0 && /^\s/.test(run.text) ? " " : "";
            const trailSpace =
              idx < coalesced.length - 1 && /\s$/.test(run.text) ? " " : "";
            const core = healNarrowColumnWrappedText(run.text);
            return {
              ...run,
              text: `${leadSpace}${core}${trailSpace}`,
            };
          })
        );
      }
    }

    if (rowCells.some((cell) => cell.length > 0)) {
      assembledRows.push(rowCells);
      assembledCellRuns.push(rowRuns);
      assembledCellShading.push(rowShading);
      rowBoldRatios.push(totalChars > 0 ? boldChars / totalChars : 0);
    }
  }

  const rawWidths = Array.from({ length: numCols }, (_, c) =>
    Math.max(14, region.colBounds[c + 1] - region.colBounds[c])
  );
  const totalWidth = rawWidths.reduce((a, b) => a + b, 0) || 1;
  const colWidthsRatio = rawWidths.map((w) => w / totalWidth);

  const colAlignments: CellAlignment[] = [];
  for (let c = 0; c < numCols; c++) {
    const dataCells = assembledRows
      .slice(assembledRows.length > 1 ? 1 : 0)
      .map((r) => r[c])
      .filter(Boolean);
    if (dataCells.length === 0) {
      colAlignments.push("left");
      continue;
    }
    const shortCodeOrNum = dataCells.filter(
      (v) => v.length <= 8 && (/^[+-]?[$€£¥]?\s*\d[\d.,/\-\s]*%?$/.test(v) || v === "-")
    ).length;
    colAlignments.push(shortCodeOrNum / dataCells.length >= 0.7 ? "center" : "left");
  }

  let hasHeader = false;
  if (assembledRows.length === 1) {
    hasHeader = true;
  } else if (assembledRows.length >= 2) {
    const r0NonEmpty = assembledRows[0].filter(Boolean);
    const r0UpperRatio =
      r0NonEmpty.length > 0
        ? r0NonEmpty.filter((c) => c === c.toUpperCase() && /[A-ZÁÉÍÓÚÑ]/.test(c)).length /
          r0NonEmpty.length
        : 0;
    const r0Shaded = assembledCellShading[0]?.some(Boolean) ?? false;
    const r0NoSlashIds = !assembledRows[0].some((c) => /\d{4,}\/\d{2}/.test(c));
    hasHeader = (rowBoldRatios[0] >= 0.5 || r0UpperRatio >= 0.55 || r0Shaded) && r0NoSlashIds;
  }

  return {
    rows: assembledRows,
    cellRuns: assembledCellRuns,
    cellShading: assembledCellShading,
    colWidthsRatio,
    colAlignments,
    hasHeader,
    consumedTokens,
  };
}
