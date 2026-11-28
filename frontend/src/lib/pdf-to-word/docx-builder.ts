"use client";

import type {
  CellAlignment,
  StructuredBlock,
  WordPageSectionData,
} from "@/lib/pdf-to-word/types";

function rowsLookLikeRepeatedHeader(
  baseHeader: string[],
  candidateRow: string[]
): boolean {
  if (baseHeader.length !== candidateRow.length) return false;
  const wordsA = baseHeader
    .flatMap((c) => c.toUpperCase().replace(/[^A-ZÁÉÍÓÚÑ0-9]+/g, " ").trim().split(/\s+/))
    .filter((w) => w.length >= 2);
  const wordsB = candidateRow
    .flatMap((c) => c.toUpperCase().replace(/[^A-ZÁÉÍÓÚÑ0-9]+/g, " ").trim().split(/\s+/))
    .filter((w) => w.length >= 2);
  if (wordsA.length === 0 || wordsB.length === 0) return false;

  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  let overlap = 0;
  for (const w of setB) {
    if (setA.has(w)) overlap++;
  }
  const similarity = overlap / Math.max(setA.size, setB.size);
  return similarity >= 0.55;
}

function colWidthsMatch(a?: number[], b?: number[]): boolean {
  if (!a || !b) return true;
  if (a.length !== b.length) return false;
  return a.every((w, idx) => Math.abs(w - b[idx]) <= 0.055);
}

/**
 * Merges consecutive multi-page tables that share identical page dimensions, orientation,
 * column count, and proportional column widths into ONE continuous Word table with native
 * Repeat Header Row (<w:tblHeader/>) — stripping repeated PDF header rows and orphan
 * header-only trailing pages automatically (works generically for any PDF).
 */
export function mergeContinuousTablesAcrossSections(
  pages: WordPageSectionData[]
): WordPageSectionData[] {
  const merged: WordPageSectionData[] = [];

  for (const page of pages) {
    const prev = merged[merged.length - 1];
    const prevLastIdx = prev ? prev.blocks.length - 1 : -1;
    const prevLast = prevLastIdx >= 0 ? prev.blocks[prevLastIdx] : null;
    const currFirst = page.blocks[0] ?? null;

    const samePageGeometry =
      prev !== undefined &&
      prev.strategy !== "visual-page" &&
      page.strategy !== "visual-page" &&
      prev.orientation === page.orientation &&
      Math.abs(prev.pageWidthPt - page.pageWidthPt) <= 8 &&
      Math.abs(prev.pageHeightPt - page.pageHeightPt) <= 8;

    const canMergeTable =
      samePageGeometry &&
      prevLast !== null &&
      prevLast.type === "table" &&
      currFirst !== null &&
      currFirst.type === "table" &&
      prevLast.rows.length > 0 &&
      currFirst.rows.length > 0 &&
      prevLast.rows[0].length === currFirst.rows[0].length &&
      colWidthsMatch(prevLast.colWidthsRatio, currFirst.colWidthsRatio);

    if (canMergeTable && prevLast?.type === "table" && currFirst?.type === "table") {
      const isRepeatedHdr =
        Boolean(prevLast.hasHeader ?? true) &&
        rowsLookLikeRepeatedHeader(prevLast.rows[0], currFirst.rows[0]);
      const rowsToAppend = isRepeatedHdr ? currFirst.rows.slice(1) : currFirst.rows;
      const baseRowOffset = prevLast.rows.length;

      prevLast.rows = [...prevLast.rows, ...rowsToAppend];
      if (prevLast.cellRuns && currFirst.cellRuns) {
        const runsToAppend = isRepeatedHdr ? currFirst.cellRuns.slice(1) : currFirst.cellRuns;
        prevLast.cellRuns = [...prevLast.cellRuns, ...runsToAppend];
      }
      if (prevLast.cellShading && currFirst.cellShading) {
        const shdToAppend = isRepeatedHdr
          ? currFirst.cellShading.slice(1)
          : currFirst.cellShading;
        prevLast.cellShading = [...prevLast.cellShading, ...shdToAppend];
      }
      if (currFirst.merges && currFirst.merges.length > 0) {
        const shift = isRepeatedHdr ? baseRowOffset - 1 : baseRowOffset;
        const shiftedMerges = currFirst.merges
          .filter((m) => !(isRepeatedHdr && m.startRow === 0))
          .map((m) => ({
            ...m,
            startRow: m.startRow + shift,
            endRow: m.endRow + shift,
          }));
        prevLast.merges = [...(prevLast.merges ?? []), ...shiftedMerges];
      }

      // If the continuation page had any blocks after the table (e.g. closing notes), keep them right after
      if (page.blocks.length > 1) {
        prev.blocks.push(...page.blocks.slice(1));
      }
      continue;
    }

    // Clone shallowly so caller input isn't mutated unexpectedly
    merged.push({
      ...page,
      blocks: page.blocks.map((b) =>
        b.type === "table"
          ? {
              ...b,
              rows: [...b.rows],
              cellRuns: b.cellRuns ? [...b.cellRuns] : undefined,
              cellShading: b.cellShading ? [...b.cellShading] : undefined,
            }
          : b
      ),
    });
  }

  return merged;
}

/** Strips XML 1.0 illegal control characters so Microsoft Word always opens the DOCX cleanly. */
export function sanitizeXmlText(input: string): string {
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, "");
}

/**
 * Computes balanced margins (in points) appropriate for the PDF's real page size
 * and strategy (tight margins for full-page visual fidelity, comfortable proportional
 * margins for editable text/mixed pages).
 */
export function computePageMarginsPt(
  pageWidthPt: number,
  pageHeightPt: number,
  isVisualPage: boolean
): { top: number; right: number; bottom: number; left: number } {
  if (isVisualPage) {
    // 6pt (~0.08 in) clean perimeter prevents Word clipping while preserving near 1:1 visual scale
    return { top: 6, right: 6, bottom: 6, left: 6 };
  }
  const marginX = Math.max(24, Math.min(54, Math.round(pageWidthPt * 0.075)));
  const marginY = Math.max(24, Math.min(54, Math.round(pageHeightPt * 0.06)));
  return { top: marginY, right: marginX, bottom: marginY, left: marginX };
}

/**
 * Builds a valid multi-section DOCX Blob where every page preserves the original PDF's
 * exact width, height, and orientation (portrait/landscape), with zero forced blank pages
 * and crisp proportional images.
 */
export async function buildWordDocumentBlob(
  pages: WordPageSectionData[],
  modeLabel: string
): Promise<Blob> {
  const docx = await import("docx");
  const {
    AlignmentType,
    BorderStyle,
    Document,
    HeadingLevel,
    ImageRun,
    LevelFormat,
    Packer,
    PageOrientation,
    Paragraph,
    SectionType,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = docx;

  const mapAlignment = (align?: CellAlignment) => {
    if (align === "center") return AlignmentType.CENTER;
    if (align === "right") return AlignmentType.RIGHT;
    return AlignmentType.LEFT;
  };

  const makeTextRuns = (
    fallbackText: string,
    runs: Array<{ text: string; bold: boolean; italic: boolean }> | undefined,
    opts: { size: number; color: string; defaultBold?: boolean; defaultItalic?: boolean }
  ) => {
    if (runs && runs.length > 0) {
      return runs
        .filter((r) => sanitizeXmlText(r.text).length > 0)
        .map(
          (r) =>
            new TextRun({
              text: sanitizeXmlText(r.text),
              bold: r.bold,
              italics: r.italic || undefined,
              font: "Calibri",
              size: opts.size,
              color: opts.color,
            })
        );
    }
    return [
      new TextRun({
        text: sanitizeXmlText(fallbackText),
        bold: Boolean(opts.defaultBold),
        italics: opts.defaultItalic || undefined,
        font: "Calibri",
        size: opts.size,
        color: opts.color,
      }),
    ];
  };

  /** Picks crisp contrasting text color when a cell has a dark background fill (e.g. navy header). */
  const textColorForFill = (fillHex?: string): string => {
    if (!fillHex || fillHex.length !== 6) return "111827";
    const r = parseInt(fillHex.slice(0, 2), 16);
    const g = parseInt(fillHex.slice(2, 4), 16);
    const b = parseInt(fillHex.slice(4, 6), 16);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    return lum < 125 ? "FFFFFF" : "111827";
  };

  const normalizedPages = mergeContinuousTablesAcrossSections(pages);

  const sections = normalizedPages.map((pageData, idx) => {
    const isVisualOnlyPage =
      pageData.strategy === "visual-page" &&
      pageData.blocks.length === 1 &&
      pageData.blocks[0].type === "graphic";
    const marginsPt = computePageMarginsPt(
      pageData.pageWidthPt,
      pageData.pageHeightPt,
      isVisualOnlyPage
    );

    const compactPage = pageData.pageWidthPt < 460;
    const baseBodyHalfPt = compactPage ? 19 : 21;
    const h1HalfPt = compactPage ? 26 : 30;
    const h2HalfPt = compactPage ? 22 : 26;
    const h3HalfPt = compactPage ? 20 : 22;
    const tableHalfPt = compactPage ? 17 : 19;

    // Physical printable width in DXA twips (respecting landscape horizontal width!)
    const physicalWidthTwips = Math.max(2880, Math.round(pageData.pageWidthPt * 20));
    const physicalHeightTwips = Math.max(2880, Math.round(pageData.pageHeightPt * 20));
    const printableWidthTwips = Math.max(
      2400,
      physicalWidthTwips - Math.round((marginsPt.left + marginsPt.right) * 20)
    );

    const children: Array<
      InstanceType<typeof Paragraph> | InstanceType<typeof Table>
    > = [];

    const blocks: StructuredBlock[] = pageData.blocks;
    if (blocks.length === 0) {
      children.push(
        new Paragraph({
          spacing: { before: 0, after: 0 },
          children: [new TextRun({ text: "", font: "Calibri", size: baseBodyHalfPt })],
        })
      );
    } else {
      for (const block of blocks) {
        if (block.type === "graphic") {
          const g = block.graphic;
          children.push(
            new Paragraph({
              alignment: mapAlignment(g.alignment),
              spacing:
                g.kind === "full-page"
                  ? { before: 0, after: 0, line: 240 }
                  : { before: 80, after: 100 },
              children: [
                new ImageRun({
                  type: g.format,
                  data: g.data,
                  transformation: {
                    width: g.wordWidthPx,
                    height: g.wordHeightPx,
                  },
                }),
              ],
            })
          );
        } else if (block.type === "heading") {
          const headingStyle =
            block.level === 1
              ? HeadingLevel.HEADING_1
              : block.level === 2
                ? HeadingLevel.HEADING_2
                : HeadingLevel.HEADING_3;
          const headingSize =
            block.level === 1 ? h1HalfPt : block.level === 2 ? h2HalfPt : h3HalfPt;
          children.push(
            new Paragraph({
              heading: headingStyle,
              alignment: mapAlignment(block.alignment),
              spacing: { before: compactPage ? 120 : 180, after: compactPage ? 70 : 90 },
              children: makeTextRuns(block.text, undefined, {
                size: headingSize,
                color: "111827",
                defaultBold: true,
              }),
            })
          );
        } else if (block.type === "list") {
          const numRef =
            block.listKind === "decimal"
              ? "pdfnauta-decimal"
              : block.listKind === "lowerLetter"
                ? "pdfnauta-lower-letter"
                : "pdfnauta-bullet";
          const level = Math.min(1, Math.max(0, block.indentLevel ?? 0));
          children.push(
            new Paragraph({
              numbering: { reference: numRef, level },
              spacing: { before: 30, after: compactPage ? 50 : 65 },
              children: makeTextRuns(block.text, block.runs, {
                size: baseBodyHalfPt,
                color: "1F2937",
                defaultBold: false,
              }),
            })
          );
        } else if (block.type === "paragraph") {
          const targetHalfPt =
            block.fontSizePt && block.fontSizePt >= 7 && block.fontSizePt <= 16
              ? Math.round(Math.min(28, Math.max(15, block.fontSizePt * 2)))
              : baseBodyHalfPt;
          children.push(
            new Paragraph({
              alignment: mapAlignment(block.alignment),
              spacing: { before: 40, after: compactPage ? 75 : 100 },
              children: makeTextRuns(block.text, block.runs, {
                size: targetHalfPt,
                color: "1F2937",
                defaultBold: Boolean(block.isBold),
                defaultItalic: Boolean(block.isItalic),
              }),
            })
          );
        } else if (block.type === "table") {
          const colCount = Math.max(1, block.rows[0]?.length || 1);
          const isWideDenseTable = colCount >= 8;
          const cellFontHalfPt = isWideDenseTable ? 15 : tableHalfPt;
          const cellPadX = isWideDenseTable ? 50 : 90;
          const cellPadY = isWideDenseTable ? 45 : 65;

          const ratios =
            block.colWidthsRatio && block.colWidthsRatio.length === colCount
              ? block.colWidthsRatio
              : Array<number>(colCount).fill(1 / colCount);
          const ratioSum = ratios.reduce((a, b) => a + b, 0) || 1;
          const colWidthsDxa = ratios.map((r) =>
            Math.max(360, Math.round((r / ratioSum) * printableWidthTwips))
          );

          const thinBorder = {
            style: BorderStyle.SINGLE,
            size: 4,
            color: "CBD5E1",
          };

          const mergeSpans = new Map<string, number>();
          const skipCells = new Set<string>();
          for (const m of block.merges ?? []) {
            if (m.endCol > m.startCol) {
              mergeSpans.set(`${m.startRow}:${m.startCol}`, m.endCol - m.startCol + 1);
              for (let c = m.startCol + 1; c <= m.endCol; c++) {
                skipCells.add(`${m.startRow}:${c}`);
              }
            }
          }

          const hasDetectedHeaderShading =
            block.cellShading?.[0]?.some((hex) => Boolean(hex)) ?? false;

          const tableRows = block.rows.map((row, rowIdx) => {
            const isHeader = Boolean(block.hasHeader ?? true) && rowIdx === 0;
            const rowCells: InstanceType<typeof TableCell>[] = [];

            for (let cIdx = 0; cIdx < colCount; cIdx++) {
              if (skipCells.has(`${rowIdx}:${cIdx}`)) continue;
              const span = mergeSpans.get(`${rowIdx}:${cIdx}`) ?? 1;
              const cellText = sanitizeXmlText(row[cIdx] ?? "");
              const colAlign = block.colAlignments?.[cIdx] ?? "left";
              let spanWidthDxa = 0;
              for (let s = 0; s < span && cIdx + s < colWidthsDxa.length; s++) {
                spanWidthDxa += colWidthsDxa[cIdx + s];
              }

              const detectedFill = block.cellShading?.[rowIdx]?.[cIdx];
              const fillHex =
                detectedFill ?? (isHeader && !hasDetectedHeaderShading ? "F1F5F9" : undefined);
              const cellRuns = block.cellRuns?.[rowIdx]?.[cIdx];
              const cellColor = textColorForFill(fillHex);

              rowCells.push(
                new TableCell({
                  columnSpan: span > 1 ? span : undefined,
                  width: { size: spanWidthDxa, type: WidthType.DXA },
                  shading: fillHex
                    ? {
                        type: ShadingType.CLEAR,
                        color: "auto",
                        fill: fillHex,
                      }
                    : undefined,
                  margins: { top: cellPadY, bottom: cellPadY, left: cellPadX, right: cellPadX },
                  borders: {
                    top: thinBorder,
                    bottom: thinBorder,
                    left: thinBorder,
                    right: thinBorder,
                  },
                  children: [
                    new Paragraph({
                      alignment: mapAlignment(colAlign),
                      spacing: { before: 0, after: 0 },
                      children: makeTextRuns(cellText, cellRuns, {
                        size: cellFontHalfPt,
                        color: cellColor,
                        defaultBold: isHeader,
                      }),
                    }),
                  ],
                })
              );
            }

            return new TableRow({
              tableHeader: isHeader,
              cantSplit: true,
              children: rowCells,
            });
          });

          const totalTableDxa = colWidthsDxa.reduce((a, b) => a + b, 0);
          children.push(
            new Table({
              columnWidths: colWidthsDxa,
              width: { size: totalTableDxa, type: WidthType.DXA },
              rows: tableRows,
            })
          );
          children.push(new Paragraph({ spacing: { before: 40, after: 60 } }));
        }
      }
    }

    // IMPORTANT: docx@9 swaps width and height internally when orientation === LANDSCAPE!
    // Passing short-edge as width and long-edge as height produces valid OOXML:
    // <w:pgSz w:w="16840" w:h="11900" w:orient="landscape"/> (true wide landscape page!).
    const isLandscape = pageData.orientation === "landscape";
    const sizeWidthTwips = isLandscape
      ? Math.min(physicalWidthTwips, physicalHeightTwips)
      : physicalWidthTwips;
    const sizeHeightTwips = isLandscape
      ? Math.max(physicalWidthTwips, physicalHeightTwips)
      : physicalHeightTwips;

    return {
      properties: {
        type: idx === 0 ? undefined : SectionType.NEXT_PAGE,
        page: {
          size: {
            width: sizeWidthTwips,
            height: sizeHeightTwips,
            orientation: isLandscape
              ? PageOrientation.LANDSCAPE
              : PageOrientation.PORTRAIT,
          },
          margin: {
            top: Math.round(marginsPt.top * 20),
            right: Math.round(marginsPt.right * 20),
            bottom: Math.round(marginsPt.bottom * 20),
            left: Math.round(marginsPt.left * 20),
          },
        },
      },
      children,
    };
  });

  const doc = new Document({
    creator: "PDFNauta by JoApps",
    description: `Documento convertido 100% en tu navegador con PDFNauta (${modeLabel})`,
    numbering: {
      config: [
        {
          reference: "pdfnauta-bullet",
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: "\u2022",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 480, hanging: 240 } } },
            },
            {
              level: 1,
              format: LevelFormat.BULLET,
              text: "\u25E6",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 840, hanging: 240 } } },
            },
          ],
        },
        {
          reference: "pdfnauta-decimal",
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: "%1.",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 480, hanging: 240 } } },
            },
            {
              level: 1,
              format: LevelFormat.LOWER_LETTER,
              text: "%2)",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 840, hanging: 240 } } },
            },
          ],
        },
        {
          reference: "pdfnauta-lower-letter",
          levels: [
            {
              level: 0,
              format: LevelFormat.LOWER_LETTER,
              text: "%1)",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 480, hanging: 240 } } },
            },
            {
              level: 1,
              format: LevelFormat.LOWER_ROMAN,
              text: "%2)",
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: 840, hanging: 240 } } },
            },
          ],
        },
      ],
    },
    sections,
  });

  return Packer.toBlob(doc);
}
