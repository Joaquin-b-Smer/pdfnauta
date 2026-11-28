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
        b.type === "table" ? { ...b, rows: [...b.rows] } : b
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

    // Compact pages (like A5 manuals ~397pt wide) use slightly tighter typography so text fits naturally
    const compactPage = pageData.pageWidthPt < 460;
    const baseBodyHalfPt = compactPage ? 19 : 21; // 9.5pt vs 10.5pt
    const h1HalfPt = compactPage ? 26 : 30; // 13pt vs 15pt
    const h2HalfPt = compactPage ? 22 : 24; // 11pt vs 12pt
    const tableHalfPt = compactPage ? 17 : 19; // 8.5pt vs 9.5pt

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
          children.push(
            new Paragraph({
              heading:
                block.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2,
              alignment: mapAlignment(block.alignment),
              spacing: { before: compactPage ? 120 : 180, after: compactPage ? 70 : 100 },
              children: [
                new TextRun({
                  text: sanitizeXmlText(block.text),
                  bold: true,
                  font: "Calibri",
                  size: block.level === 1 ? h1HalfPt : h2HalfPt,
                  color: "111827",
                }),
              ],
            })
          );
        } else if (block.type === "list") {
          const levelOffset = (block.indentLevel ?? 0) * 240;
          children.push(
            new Paragraph({
              spacing: { before: 30, after: compactPage ? 50 : 65 },
              indent: { left: 280 + levelOffset, hanging: 160 },
              children: [
                new TextRun({
                  text: `${sanitizeXmlText(block.marker)} `,
                  bold: true,
                  font: "Calibri",
                  size: baseBodyHalfPt,
                  color: "111827",
                }),
                new TextRun({
                  text: sanitizeXmlText(block.text),
                  font: "Calibri",
                  size: baseBodyHalfPt,
                  color: "1F2937",
                }),
              ],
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
              children: [
                new TextRun({
                  text: sanitizeXmlText(block.text),
                  bold: Boolean(block.isBold),
                  font: "Calibri",
                  size: targetHalfPt,
                  color: "1F2937",
                }),
              ],
            })
          );
        } else if (block.type === "table") {
          const colCount = Math.max(1, block.rows[0]?.length || 1);
          const isWideDenseTable = colCount >= 8;
          const cellFontHalfPt = isWideDenseTable ? 15 : tableHalfPt;
          const cellPadX = isWideDenseTable ? 50 : 90;
          const cellPadY = isWideDenseTable ? 45 : 65;

          // Compute exact DXA column widths from PDF grid proportions (or equal fallback)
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

              rowCells.push(
                new TableCell({
                  columnSpan: span > 1 ? span : undefined,
                  width: { size: spanWidthDxa, type: WidthType.DXA },
                  shading: isHeader
                    ? {
                        type: ShadingType.CLEAR,
                        color: "auto",
                        fill: "F1F5F9",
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
                      children: [
                        new TextRun({
                          text: cellText,
                          bold: isHeader,
                          font: "Calibri",
                          size: cellFontHalfPt,
                          color: "111827",
                        }),
                      ],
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
    sections,
  });

  return Packer.toBlob(doc);
}
