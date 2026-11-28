"use client";

import { parseCellValue } from "./value-parser";
import type { CellDataType, ExtractedTable } from "./types";

function sanitizeSheetName(raw: string, usedNames: Set<string>, index: number): string {
  // Excel sheet names cannot contain : \ / ? * [ ] and max length is 31 chars
  let base = raw.replace(/[:\\/?*[\]]+/g, " ").replace(/\s+/g, " ").trim();
  if (!base) base = `Tabla ${index + 1}`;
  base = base.slice(0, 28);

  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const tag = ` (${suffix++})`;
    candidate = `${base.slice(0, 31 - tag.length)}${tag}`;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function buildNumberFormat(
  type: CellDataType,
  currencySymbol?: string,
  decimals = 2
): string | undefined {
  const dec = Math.min(Math.max(0, decimals), 4);
  const decPattern = dec > 0 ? `.${"0".repeat(dec)}` : "";

  if (type === "currency") {
    const sym = currencySymbol === "€" ? "€" : currencySymbol === "US$" ? "US$" : "$";
    return `"${sym} "#,##0.00;-"${sym} "#,##0.00`;
  }
  if (type === "percent") {
    return dec > 0 ? `0.${"0".repeat(dec)}%` : "0%";
  }
  if (type === "date") {
    return "dd/mm/yyyy";
  }
  if (type === "number") {
    return dec > 0 ? `#,##0${decPattern}` : "#,##0";
  }
  return undefined;
}

/**
 * Generates a professionally formatted, typed .xlsx Blob using lazy-loaded ExcelJS.
 * Creates one independent worksheet per detected table, preserving data types,
 * merged cells, auto-fitted column widths, frozen headers, and filters.
 */
export async function buildStyledExcelBlob(
  tables: ExtractedTable[]
): Promise<Blob> {
  // Lazy-load ExcelJS only when user exports so initial page bundle stays light
  const ExcelJSModule = await import("exceljs");
  const ExcelJS = ExcelJSModule.default ?? ExcelJSModule;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PDFNauta by JoApps";
  workbook.created = new Date();
  workbook.modified = new Date();

  const usedSheetNames = new Set<string>();

  tables.forEach((table, tableIdx) => {
    const sheetName = sanitizeSheetName(table.name, usedSheetNames, tableIdx);
    const worksheet = workbook.addWorksheet(sheetName, {
      views: [
        {
          state: table.hasDetectedHeader && table.rows.length > 1 ? "frozen" : "normal",
          ySplit: table.hasDetectedHeader && table.rows.length > 1 ? 1 : 0,
        },
      ],
    });

    const colCount = table.rows[0]?.length ?? 1;
    const colMaxWidths = Array<number>(colCount).fill(10);

    // Track cells covered by horizontal/vertical merges so we don't duplicate text inside merged children
    const coveredByMerge = new Set<string>();
    for (const m of table.merges) {
      for (let r = m.startRow; r <= m.endRow; r++) {
        for (let c = m.startCol; c <= m.endCol; c++) {
          if (r === m.startRow && c === m.startCol) continue;
          coveredByMerge.add(`${r}:${c}`);
        }
      }
    }

    table.rows.forEach((rowData, rIdx) => {
      const isHeader = table.hasDetectedHeader && rIdx === 0;
      const excelRow = worksheet.getRow(rIdx + 1);

      for (let cIdx = 0; cIdx < colCount; cIdx++) {
        const cell = excelRow.getCell(cIdx + 1);
        const raw = coveredByMerge.has(`${rIdx}:${cIdx}`)
          ? ""
          : (rowData[cIdx] ?? "").trim();

        const colDominantType = table.columnTypes[cIdx] ?? "text";

        if (isHeader) {
          cell.value = raw;
          cell.font = {
            name: "Calibri",
            size: 11,
            bold: true,
            color: { argb: "FFFFFFFF" },
          };
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FF217346" },
          };
          cell.alignment = {
            vertical: "middle",
            horizontal:
              colDominantType === "number" ||
              colDominantType === "currency" ||
              colDominantType === "percent"
                ? "right"
                : colDominantType === "date"
                  ? "center"
                  : "left",
            wrapText: true,
          };
        } else {
          const parsed = parseCellValue(raw);

          if (parsed.type === "empty") {
            cell.value = "";
          } else if (parsed.type === "date" && parsed.dateValue) {
            cell.value = parsed.dateValue;
            cell.numFmt = buildNumberFormat("date")!;
          } else if (
            (parsed.type === "currency" ||
              parsed.type === "percent" ||
              parsed.type === "number") &&
            typeof parsed.numericValue === "number"
          ) {
            cell.value = parsed.numericValue;
            const fmt = buildNumberFormat(
              parsed.type,
              parsed.currencySymbol,
              parsed.decimals
            );
            if (fmt) cell.numFmt = fmt;
          } else {
            cell.value = raw;
          }

          cell.font = {
            name: "Calibri",
            size: 10.5,
            color: { argb: "FF111827" },
          };

          // Subtle zebra striping on even data rows
          if (rIdx % 2 === 0) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFF8FAFC" },
            };
          }

          const alignType =
            parsed.type === "empty" ? colDominantType : parsed.type;
          cell.alignment = {
            vertical: "middle",
            horizontal:
              alignType === "number" ||
              alignType === "currency" ||
              alignType === "percent"
                ? "right"
                : alignType === "date"
                  ? "center"
                  : "left",
            wrapText: true,
          };
        }

        // Crisp subtle grid borders
        cell.border = {
          top: { style: "thin", color: { argb: "FFD1D5DB" } },
          bottom: { style: "thin", color: { argb: "FFD1D5DB" } },
          left: { style: "thin", color: { argb: "FFD1D5DB" } },
          right: { style: "thin", color: { argb: "FFD1D5DB" } },
        };

        // Track display length for auto column width (ignore spanning merged cells)
        const isMergedAnchor = table.merges.some(
          (m) => m.startRow === rIdx && m.startCol === cIdx && m.endCol > m.startCol
        );
        if (!isMergedAnchor && raw.length > colMaxWidths[cIdx]) {
          colMaxWidths[cIdx] = raw.length;
        }
      }

      excelRow.height = isHeader ? 24 : 20;
    });

    // Apply real Excel merged cells (1-based coordinates)
    for (const m of table.merges) {
      if (
        m.startRow >= 0 &&
        m.endRow < table.rows.length &&
        m.startCol >= 0 &&
        m.endCol < colCount &&
        (m.endRow > m.startRow || m.endCol > m.startCol)
      ) {
        try {
          worksheet.mergeCells(
            m.startRow + 1,
            m.startCol + 1,
            m.endRow + 1,
            m.endCol + 1
          );
        } catch {
          // Ignore overlapping merge edge cases safely
        }
      }
    }

    // Auto-fit column widths (with comfortable padding so numbers/dates never show ###)
    for (let c = 0; c < colCount; c++) {
      const colType = table.columnTypes[c];
      const minW = colType === "date" ? 13 : colType === "currency" ? 15 : 10;
      const computed = Math.max(minW, Math.min(colMaxWidths[c] + 4, 48));
      worksheet.getColumn(c + 1).width = computed;
    }

    // Enable AutoFilter on header row when table has headers & no header merges blocking filter
    const headerHasMerge = table.merges.some((m) => m.startRow === 0);
    if (table.hasDetectedHeader && table.rows.length > 1 && !headerHasMerge) {
      worksheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: table.rows.length, column: colCount },
      };
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}
