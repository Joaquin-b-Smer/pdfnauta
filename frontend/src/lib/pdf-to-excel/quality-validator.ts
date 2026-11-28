import { parseCellValue } from "./value-parser";
import type {
  CellDataType,
  ExtractionMethod,
  QualityIssue,
  TableQualityReport,
} from "./types";

const ISOLATED_SYMBOL_RE = /^(US\$|U\$S|USD|ARS|EUR|\$|€|£|%|-|\+|−)$/i;
const FRAGMENT_DECIMAL_RE = /^[.,]\d{1,3}$/;

export function validateExtractedTable(params: {
  rows: string[][];
  hasDetectedHeader: boolean;
  columnTypes: CellDataType[];
  method: ExtractionMethod;
  raggedRowCount: number;
  ocrWordConfidences: number[];
  hybridDuplicatesFiltered?: number;
}): TableQualityReport {
  const {
    rows,
    hasDetectedHeader,
    columnTypes,
    method,
    raggedRowCount,
    ocrWordConfidences,
    hybridDuplicatesFiltered = 0,
  } = params;

  const issues: QualityIssue[] = [];
  const totalRows = rows.length;
  const colCount = rows[0]?.length ?? 0;
  const dataRows = hasDetectedHeader && totalRows > 1 ? rows.slice(1) : rows;
  const headerRow = hasDetectedHeader ? rows[0] : null;

  let totalCells = 0;
  let emptyCells = 0;
  for (const row of dataRows) {
    for (let c = 0; c < colCount; c++) {
      totalCells++;
      if (!row[c] || row[c].trim().length === 0) {
        emptyCells++;
      }
    }
  }

  const fillRate = totalCells > 0 ? (totalCells - emptyCells) / totalCells : 0;
  const columnConsistency =
    totalRows > 0 ? Math.max(0, 1 - raggedRowCount / totalRows) : 0;

  if (hybridDuplicatesFiltered > 0) {
    issues.push({
      code: "hybrid_duplicates_filtered",
      severity: "info",
      count: hybridDuplicatesFiltered,
      message: `Sistema anti-duplicación: se filtraron ${hybridDuplicatesFiltered} texto${hybridDuplicatesFiltered === 1 ? "" : "s"} superpuesto${hybridDuplicatesFiltered === 1 ? "" : "s"} entre capa digital e imagen OCR.`,
    });
  }

  // 1. Ragged rows (before normalization)
  if (raggedRowCount > 0) {
    const ratio = raggedRowCount / Math.max(1, totalRows);
    issues.push({
      code: "ragged_rows",
      severity: ratio > 0.25 ? "warning" : "info",
      count: raggedRowCount,
      message: `${raggedRowCount} fila${raggedRowCount === 1 ? "" : "s"} presentaban una cantidad irregular de columnas y fueron realineadas geométricamente.`,
    });
  }

  // 2. Suspicious empty cells inside otherwise dense columns (>= 75% filled)
  let suspiciousEmptyCount = 0;
  if (dataRows.length >= 3 && colCount >= 2) {
    for (let c = 0; c < colCount; c++) {
      let colFilled = 0;
      for (const row of dataRows) {
        if ((row[c] ?? "").trim().length > 0) colFilled++;
      }
      const colFillRatio = colFilled / dataRows.length;
      if (colFillRatio >= 0.75 && colFillRatio < 1) {
        for (let r = 0; r < dataRows.length - 1; r++) {
          const val = (dataRows[r][c] ?? "").trim();
          const rowHasOtherData = dataRows[r].some((v) => v.trim().length > 0);
          if (!val && rowHasOtherData) {
            suspiciousEmptyCount++;
          }
        }
      }
    }
    if (suspiciousEmptyCount > 0) {
      issues.push({
        code: "suspicious_empty_cells",
        severity: suspiciousEmptyCount >= 4 ? "warning" : "info",
        count: suspiciousEmptyCount,
        message: `Se detectaron ${suspiciousEmptyCount} celda${suspiciousEmptyCount === 1 ? "" : "s"} vacía${suspiciousEmptyCount === 1 ? "" : "s"} inusual${suspiciousEmptyCount === 1 ? "" : "es"} en columnas normalmente completas.`,
      });
    }
  }

  // 3. Split numbers / detached currency symbols
  let numericSplitCount = 0;
  for (const row of dataRows) {
    for (let c = 0; c < colCount - 1; c++) {
      const a = (row[c] ?? "").trim();
      const b = (row[c + 1] ?? "").trim();
      if (!a || !b) continue;
      if (ISOLATED_SYMBOL_RE.test(a) && parseCellValue(b).type === "number") {
        numericSplitCount++;
      } else if (parseCellValue(a).type === "number" && FRAGMENT_DECIMAL_RE.test(b)) {
        numericSplitCount++;
      }
    }
  }
  if (numericSplitCount > 0) {
    issues.push({
      code: "split_numbers",
      severity: "warning",
      count: numericSplitCount,
      message: `Se detectaron ${numericSplitCount} posible${numericSplitCount === 1 ? "" : "s"} número${numericSplitCount === 1 ? "" : "s"} o símbolo${numericSplitCount === 1 ? "" : "s"} monetario${numericSplitCount === 1 ? "" : "s"} separado${numericSplitCount === 1 ? "" : "s"} en columnas contiguas.`,
    });
  }

  // 4. Headers mixed inside data rows or numeric header row
  let mixedHeaderCount = 0;
  if (headerRow) {
    const normalizedHeader = headerRow.map((h) => h.trim().toLowerCase()).join("|");
    for (const row of dataRows) {
      const normalizedRow = row.map((v) => v.trim().toLowerCase()).join("|");
      if (normalizedHeader.length > 3 && normalizedRow === normalizedHeader) {
        mixedHeaderCount++;
      }
    }
    const numericHeaders = headerRow.filter((h) => {
      const t = parseCellValue(h).type;
      return t === "number" || t === "currency" || t === "date";
    }).length;
    if (colCount >= 2 && numericHeaders / colCount >= 0.5) {
      mixedHeaderCount++;
    }
    if (mixedHeaderCount > 0) {
      issues.push({
        code: "header_mixed_in_data",
        severity: "warning",
        count: mixedHeaderCount,
        message:
          "Posibles encabezados mezclados con filas de datos; revisá la primera fila en la vista previa.",
      });
    }
  }

  // 5. Duplicate data rows
  const seenRows = new Set<string>();
  let duplicateRowCount = 0;
  for (const row of dataRows) {
    const sig = row.map((v) => v.trim().toLowerCase()).join("§");
    if (!sig.replace(/§/g, "")) continue;
    if (seenRows.has(sig)) {
      duplicateRowCount++;
    } else {
      seenRows.add(sig);
    }
  }
  if (duplicateRowCount > 0) {
    issues.push({
      code: "duplicate_rows",
      severity: "info",
      count: duplicateRowCount,
      message: `Se encontraron ${duplicateRowCount} fila${duplicateRowCount === 1 ? "" : "s"} duplicada${duplicateRowCount === 1 ? "" : "s"} (puede ser normal en listados o extractos).`,
    });
  }

  // 6. Incomplete table structure
  const isIncomplete = colCount < 2 || dataRows.length === 0;
  if (isIncomplete) {
    issues.push({
      code: "incomplete_table",
      severity: "warning",
      message:
        colCount < 2
          ? "No se detectaron múltiples columnas claras; los datos se exportarán en una sola columna."
          : "La tabla detectada contiene muy pocas filas de datos.",
    });
  }

  // 7. OCR word confidence (real mean from Tesseract.js)
  let ocrConfidence: number | null = null;
  if (ocrWordConfidences.length > 0) {
    const sum = ocrWordConfidences.reduce((a, b) => a + b, 0);
    ocrConfidence = Math.round(sum / ocrWordConfidences.length);
    const lowWords = ocrWordConfidences.filter((c) => c < 65).length;
    if (ocrConfidence < 80 || lowWords > ocrWordConfidences.length * 0.15) {
      issues.push({
        code: "low_ocr_confidence",
        severity: ocrConfidence < 65 ? "error" : "warning",
        count: lowWords,
        message: `Confianza media de OCR: ${ocrConfidence}% (${lowWords} palabra${lowWords === 1 ? "" : "s"} con baja nitidez). Conviene revisar cifras, códigos y fechas antes de descargar.`,
      });
    }
  }

  let score =
    method === "vector-grid"
      ? 96
      : method === "geometric"
        ? 91
        : method === "ocr-grid"
          ? 88
          : method === "hybrid"
            ? 86
            : 82;

  score -= Math.min(22, Math.round((1 - columnConsistency) * 35));

  if (fillRate < 0.55) {
    score -= Math.min(18, Math.round((0.55 - fillRate) * 40));
  }

  score -= Math.min(15, numericSplitCount * 4);
  score -= Math.min(10, mixedHeaderCount * 5);
  score -= Math.min(8, Math.floor(suspiciousEmptyCount * 1.5));
  if (isIncomplete) score -= 22;

  if (ocrConfidence !== null) {
    const ocrPenalty = Math.max(0, Math.round((95 - ocrConfidence) * 0.55));
    score -= Math.min(35, ocrPenalty);
  }

  const typedCols = columnTypes.filter((t) => t !== "text" && t !== "empty").length;
  if (typedCols > 0 && colCount >= 2 && numericSplitCount === 0) {
    score = Math.min(99, score + Math.min(3, typedCols));
  }

  const confidenceScore = Math.max(15, Math.min(99, Math.round(score)));
  const level: TableQualityReport["level"] =
    confidenceScore >= 82 ? "alta" : confidenceScore >= 58 ? "media" : "baja";

  return {
    confidenceScore,
    level,
    metrics: {
      columnConsistency: Math.round(columnConsistency * 100) / 100,
      fillRate: Math.round(fillRate * 100) / 100,
      ocrConfidence,
      raggedRowCount,
      suspiciousEmptyCount,
      numericSplitCount,
      duplicateRowCount,
      mixedHeaderCount,
      hybridDuplicatesFiltered,
      totalCells,
      emptyCells,
    },
    issues,
  };
}
