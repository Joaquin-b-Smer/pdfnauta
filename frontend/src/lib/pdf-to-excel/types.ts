export type PdfDocumentType = "digital" | "scanned" | "hybrid";

export type ExtractionMethod =
  | "vector-grid"
  | "geometric"
  | "ocr"
  | "hybrid";

export type CellDataType =
  | "text"
  | "number"
  | "currency"
  | "percent"
  | "date"
  | "empty";

export interface ParsedCellValue {
  raw: string;
  type: CellDataType;
  numericValue?: number;
  dateValue?: Date;
  currencySymbol?: string;
  decimals?: number;
}

export interface PdfToken {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  fontSize: number;
  isBold: boolean;
  confidence?: number; // 0..100 for OCR tokens
}

export interface HorizontalSegment {
  y: number;
  x0: number;
  x1: number;
}

export interface VerticalSegment {
  x: number;
  y0: number;
  y1: number;
}

export interface VectorGridRegion {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  colBounds: number[]; // length = numCols + 1
  rowBounds: number[]; // length = numRows + 1
  hSegments: HorizontalSegment[];
  vSegments: VerticalSegment[];
}

export interface PageVectorGeometry {
  hSegments: HorizontalSegment[];
  vSegments: VerticalSegment[];
  gridRegions: VectorGridRegion[];
}

export interface TableMergeRange {
  startRow: number; // 0-based inclusive (including header row if present)
  startCol: number; // 0-based inclusive
  endRow: number; // 0-based inclusive
  endCol: number; // 0-based inclusive
}

export interface QualityIssue {
  code:
    | "ragged_rows"
    | "suspicious_empty_cells"
    | "split_numbers"
    | "header_mixed_in_data"
    | "duplicate_rows"
    | "incomplete_table"
    | "low_ocr_confidence";
  severity: "info" | "warning" | "error";
  message: string;
  count?: number;
}

export interface TableQualityMetrics {
  columnConsistency: number; // 0..1
  fillRate: number; // 0..1
  ocrConfidence: number | null; // 0..100 or null for digital
  raggedRowCount: number;
  suspiciousEmptyCount: number;
  numericSplitCount: number;
  duplicateRowCount: number;
  mixedHeaderCount: number;
  totalCells: number;
  emptyCells: number;
}

export interface TableQualityReport {
  confidenceScore: number; // 0..100 computed from real metrics
  level: "alta" | "media" | "baja";
  metrics: TableQualityMetrics;
  issues: QualityIssue[];
}

export interface ExtractedTable {
  id: string;
  name: string;
  pages: number[];
  method: ExtractionMethod;
  hasDetectedHeader: boolean;
  /** Row 0 is the header when hasDetectedHeader is true */
  rows: string[][];
  merges: TableMergeRange[];
  columnTypes: CellDataType[];
  quality: TableQualityReport;
  /** Raw structural diagnostics preserved for validator */
  rawDiagnostics: {
    raggedRowCount: number;
    ocrWordConfidences: number[];
    columnBounds: number[];
  };
}

export interface ExtractionProgress {
  percent: number;
  stage: string;
  currentPage?: number;
  totalPages?: number;
  usingOcr?: boolean;
}

export interface PdfExcelExtractionResult {
  documentType: PdfDocumentType;
  pageCount: number;
  digitalPages: number;
  scannedPages: number;
  tables: ExtractedTable[];
  overallConfidence: number;
  warnings: string[];
  elapsedMs: number;
}
