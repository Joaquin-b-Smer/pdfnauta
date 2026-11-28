"use client";

import type {
  CellAlignment,
  StructuredBlock,
  WordPageSectionData,
} from "@/lib/pdf-to-word/types";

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

  const sections = pages.map((pageData, idx) => {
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
          const colPct = Math.floor(100 / colCount);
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

              rowCells.push(
                new TableCell({
                  columnSpan: span > 1 ? span : undefined,
                  width: { size: colPct * span, type: WidthType.PERCENTAGE },
                  shading: isHeader
                    ? {
                        type: ShadingType.CLEAR,
                        color: "auto",
                        fill: "F1F5F9",
                      }
                    : undefined,
                  margins: { top: 65, bottom: 65, left: 90, right: 90 },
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
                          size: tableHalfPt,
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
              children: rowCells,
            });
          });

          children.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: tableRows,
            })
          );
          children.push(new Paragraph({ spacing: { before: 40, after: 60 } }));
        }
      }
    }

    // docx expects portrait dimensions in width/height when orientation is PORTRAIT,
    // and handles LANDSCAPE when width/height reflect the physical page axes.
    const widthTwips = Math.max(2880, Math.round(pageData.pageWidthPt * 20));
    const heightTwips = Math.max(2880, Math.round(pageData.pageHeightPt * 20));

    return {
      properties: {
        type: idx === 0 ? undefined : SectionType.NEXT_PAGE,
        page: {
          size: {
            width: widthTwips,
            height: heightTwips,
            orientation:
              pageData.orientation === "landscape"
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
