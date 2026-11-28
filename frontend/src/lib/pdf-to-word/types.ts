import type { BoundingBox, PdfToken, TableMergeRange } from "@/lib/pdf-to-excel/types";

export type ConversionMode = "editable" | "fidelity";

export type PageComplexityCategory = "table" | "simple" | "mixed" | "complex";

export type PageOutputStrategy =
  | "editable-text"
  | "editable-mixed"
  | "ocr-editable"
  | "visual-page";

export interface ConversionProgress {
  percent: number;
  message: string;
  page?: number;
  totalPages?: number;
  usingOcr?: boolean;
}

export interface DetectedGraphicBox extends BoundingBox {
  kind: "image" | "diagram" | "table-visual";
  areaRatio: number;
  /** Number of raw images or vector paths merged into this graphic composition */
  memberCount: number;
}

export interface CapturedWordGraphic {
  kind: "image" | "diagram" | "table-visual" | "full-page";
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  data: Uint8Array;
  format: "png" | "jpg";
  /** Target width/height in Word 96-DPI pixels preserving exact original aspect ratio */
  wordWidthPx: number;
  wordHeightPx: number;
  alignment: "left" | "center" | "right";
}

export type CellAlignment = "left" | "center" | "right";

export type StructuredBlock =
  | {
      type: "heading";
      y0: number;
      level: 1 | 2;
      text: string;
      alignment?: CellAlignment;
    }
  | {
      type: "paragraph";
      y0: number;
      text: string;
      isBold?: boolean;
      fontSizePt?: number;
      alignment?: CellAlignment;
    }
  | {
      type: "list";
      y0: number;
      text: string;
      marker: string;
      indentLevel?: number;
    }
  | {
      type: "table";
      y0: number;
      rows: string[][];
      merges?: TableMergeRange[];
      hasHeader?: boolean;
      colAlignments?: CellAlignment[];
      /** Exact proportional column widths (0..1, summing to 1) from PDF vertical grid lines */
      colWidthsRatio?: number[];
    }
  | {
      type: "graphic";
      y0: number;
      graphic: CapturedWordGraphic;
    };

export interface PageComplexityMetrics {
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  orientation: "portrait" | "landscape";
  charCount: number;
  tokenCount: number;
  hasNativeText: boolean;
  rawImageCount: number;
  mergedGraphicCount: number;
  totalImageAreaRatio: number;
  overlappingImagePairs: number;
  sideBySideImagePairs: number;
  curvePathCount: number;
  diagonalPathCount: number;
  hLineCount: number;
  vLineCount: number;
  rectCount: number;
  textNearImageCount: number;
  textNearImageRatio: number;
  textInsideImageCount: number;
  multiColumnBandRatio: number;
  vectorTableCount: number;
  complexTableCount: number;
  rotatedTextCount: number;
  duplicateOverstrikeCount: number;
}

export interface PageConversionDecision {
  pageNumber: number;
  category: PageComplexityCategory;
  strategy: PageOutputStrategy;
  confidence: number; // 0.0 .. 1.0
  isEditable: boolean;
  reasons: string[];
  metrics: PageComplexityMetrics;
}

export interface WordPageSectionData {
  pageNumber: number;
  pageWidthPt: number;
  pageHeightPt: number;
  orientation: "portrait" | "landscape";
  strategy: PageOutputStrategy;
  blocks: StructuredBlock[];
}

export interface PdfToWordResult {
  blob: Blob;
  mode: ConversionMode;
  pageCount: number;
  editablePages: number[];
  visualPages: number[];
  ocrPages: number;
  textPages: number;
  tablesDetected: number;
  tablesAsImages: number;
  imagesEmbedded: number;
  diagramsEmbedded: number;
  pageDecisions: PageConversionDecision[];
}

export interface NativePageExtraction {
  tokens: PdfToken[];
  pageWidth: number;
  pageHeight: number;
  meaningfulChars: number;
  rotatedTextCount: number;
  duplicateOverstrikeCount: number;
}
