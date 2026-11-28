export type PdfDocumentType = "digital" | "scanned" | "hybrid";

export type ExtractionMethod =
  | "vector-grid"
  | "geometric"
  | "ocr"
  | "ocr-grid"
  | "hybrid";

export type CellDataType =
  | "text"
  | "number"
  | "currency"
  | "percent"
  | "date"
  | "empty";

export type PageRegionKind =
  | "digital-text"
  | "digital-table"
  | "image-text"
  | "scanned-table"
  | "diagram-illustration";

export interface BoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface EmbeddedImageBox extends BoundingBox {
  id: string;
  areaRatio: number; // fraction of page area (0..1)
}

export interface PageRegion extends BoundingBox {
  id: string;
  pageNumber: number;
  kind: PageRegionKind;
  ocrApplied: boolean;
  tokenCount: number;
  reason?: string;
}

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
  source?: "digital" | "ocr";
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

export interface VectorGridRegion extends BoundingBox {
  colBounds: number[]; // length = numCols + 1
  rowBounds: number[]; // length = numRows + 1
  hSegments: HorizontalSegment[];
  vSegments: VerticalSegment[];
  /** True when vertical dividers frame the header and horizontal rules define data rows */
  headerGuided?: boolean;
}

export interface PageVectorGeometry {
  hSegments: HorizontalSegment[];
  vSegments: VerticalSegment[];
  gridRegions: VectorGridRegion[];
  embeddedImages: EmbeddedImageBox[];
  nonAxisPathCount: number;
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
    | "low_ocr_confidence"
    | "hybrid_duplicates_filtered";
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
  hybridDuplicatesFiltered: number;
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
    hybridDuplicatesFiltered: number;
  };
}

export interface ExtractionProgress {
  percent: number;
  stage: string;
  currentPage?: number;
  totalPages?: number;
  usingOcr?: boolean;
}

export interface PageAnalysisSummary {
  pageNumber: number;
  regions: PageRegion[];
  ocrRegionsCount: number;
  diagramsSkippedCount: number;
  duplicatesFilteredCount: number;
}

export interface PdfExcelExtractionResult {
  documentType: PdfDocumentType;
  pageCount: number;
  digitalPages: number;
  scannedPages: number;
  mixedPages: number;
  regionsDetected: number;
  ocrRegionsProcessed: number;
  diagramsSkipped: number;
  duplicatesFiltered: number;
  pageSummaries: PageAnalysisSummary[];
  tables: ExtractedTable[];
  overallConfidence: number;
  warnings: string[];
  elapsedMs: number;
}
