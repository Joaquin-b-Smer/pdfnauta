"use client";

import * as React from "react";
import {
  FileSpreadsheet,
  Download,
  Loader2,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Table2,
  ShieldCheck,
  ScanText,
  Info,
  Pencil,
  Layers,
  Eye,
  X,
} from "lucide-react";
import { FileDropzone } from "@/components/file-dropzone";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { usePendingFile } from "@/context/pending-file-context";
import { downloadBlob, formatBytes, stripExtension } from "@/lib/utils";
import { extractTablesFromPdfAdvanced } from "@/lib/pdf-to-excel/engine";
import { buildStyledExcelBlob } from "@/lib/pdf-to-excel/excel-exporter";
import { inferColumnTypes } from "@/lib/pdf-to-excel/value-parser";
import { validateExtractedTable } from "@/lib/pdf-to-excel/quality-validator";
import type {
  CellDataType,
  ExtractedTable,
  ExtractionMethod,
  ExtractionProgress,
  PdfDocumentType,
  PdfExcelExtractionResult,
} from "@/lib/pdf-to-excel/types";

const MAX_EXCEL_FILE_MB = 35;
const MAX_EXCEL_FILE_BYTES = MAX_EXCEL_FILE_MB * 1024 * 1024;
const DEFAULT_PREVIEW_ROWS = 12;
const EXPANDED_PREVIEW_ROWS = 150;

const DOC_TYPE_LABELS: Record<PdfDocumentType, string> = {
  digital: "PDF Digital (texto nativo)",
  scanned: "PDF Escaneado (OCR)",
  hybrid: "PDF Mixto (Digital + OCR)",
};

const METHOD_LABELS: Record<ExtractionMethod, string> = {
  "vector-grid": "Líneas y bordes vectoriales",
  geometric: "Reconstrucción geométrica",
  ocr: "OCR local (Tesseract)",
  "ocr-grid": "Grilla escaneada (OCR)",
  hybrid: "Híbrido (Digital + OCR)",
};

const COL_TYPE_LABELS: Record<CellDataType, string> = {
  currency: "Moneda",
  number: "Número",
  percent: "%",
  date: "Fecha",
  text: "Texto",
  empty: "Vacía",
};

export function PdfToExcelTool() {
  const { consumePendingFile } = usePendingFile();
  const [file, setFile] = React.useState<File | null>(null);
  const [forceOcr, setForceOcr] = React.useState(false);

  const [extracting, setExtracting] = React.useState(false);
  const [progress, setProgress] = React.useState<ExtractionProgress>({
    percent: 0,
    stage: "Analizando estructura del PDF…",
  });
  const [downloading, setDownloading] = React.useState(false);
  const [result, setResult] = React.useState<PdfExcelExtractionResult | null>(null);
  const [tables, setTables] = React.useState<ExtractedTable[]>([]);
  const [activeTableIdx, setActiveTableIdx] = React.useState(0);
  const [showAllRows, setShowAllRows] = React.useState(false);
  const [editMode, setEditMode] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [doneMessage, setDoneMessage] = React.useState<string | null>(null);

  const abortRef = React.useRef<AbortController | null>(null);

  const runExtraction = React.useCallback(
    async (targetFile: File, forceOcrFlag: boolean) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setExtracting(true);
      setError(null);
      setDoneMessage(null);
      setResult(null);
      setTables([]);
      setActiveTableIdx(0);
      setShowAllRows(false);
      setEditMode(false);
      setProgress({ percent: 3, stage: "Analizando estructura del PDF…" });

      try {
        const extracted = await extractTablesFromPdfAdvanced(targetFile, {
          forceOcr: forceOcrFlag,
          onProgress: setProgress,
          signal: controller.signal,
        });

        setResult(extracted);
        setTables(extracted.tables);
        if (extracted.tables.length === 0) {
          setError(
            extracted.warnings[0] ||
              "No se pudieron reconocer tablas con datos en este documento."
          );
        }
      } catch (err) {
        if (controller.signal.aborted) {
          setError("Proceso cancelado.");
        } else {
          setError(
            err instanceof Error
              ? err.message
              : "No pudimos leer este PDF. Verificá que no esté dañado ni protegido con contraseña."
          );
        }
      } finally {
        setExtracting(false);
      }
    },
    []
  );

  const handleSelectFile = React.useCallback(
    async (selected: File) => {
      setError(null);
      setDoneMessage(null);

      const isPdf =
        selected.type === "application/pdf" ||
        selected.name.toLowerCase().endsWith(".pdf");

      if (!isPdf) {
        setFile(null);
        setError("Solo se aceptan archivos en formato .pdf.");
        return;
      }

      if (selected.size > MAX_EXCEL_FILE_BYTES) {
        setFile(null);
        setError(
          `El archivo pesa ${formatBytes(selected.size)} y supera el máximo recomendado de ${MAX_EXCEL_FILE_MB} MB para procesarlo con fluidez en el navegador.`
        );
        return;
      }

      setFile(selected);
      await runExtraction(selected, forceOcr);
    },
    [forceOcr, runExtraction]
  );

  React.useEffect(() => {
    const pending = consumePendingFile();
    if (pending) {
      void handleSelectFile(pending);
    }
  }, [consumePendingFile, handleSelectFile]);

  React.useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleCellEdit = (
    tableIndex: number,
    rowIndex: number,
    colIndex: number,
    nextValue: string
  ) => {
    setTables((prev) =>
      prev.map((tbl, idx) => {
        if (idx !== tableIndex) return tbl;
        const nextRows = tbl.rows.map((r, rIdx) =>
          rIdx === rowIndex
            ? r.map((cell, cIdx) => (cIdx === colIndex ? nextValue : cell))
            : r
        );
        const nextColTypes = inferColumnTypes(nextRows, tbl.hasDetectedHeader);
        const nextQuality = validateExtractedTable({
          rows: nextRows,
          hasDetectedHeader: tbl.hasDetectedHeader,
          columnTypes: nextColTypes,
          method: tbl.method,
          raggedRowCount: tbl.rawDiagnostics.raggedRowCount,
          ocrWordConfidences: tbl.rawDiagnostics.ocrWordConfidences,
        });
        return {
          ...tbl,
          rows: nextRows,
          columnTypes: nextColTypes,
          quality: nextQuality,
        };
      })
    );
  };

  const handleDownloadExcel = async () => {
    if (!file || tables.length === 0 || downloading || extracting) return;
    setDownloading(true);
    setError(null);

    try {
      const blob = await buildStyledExcelBlob(tables);
      const outName = `${stripExtension(file.name)}.xlsx`;
      downloadBlob(blob, outName);

      const totalRows = tables.reduce((acc, tbl) => acc + tbl.rows.length, 0);
      setDoneMessage(
        `¡Listo! Se descargó "${outName}" con ${tables.length} hoja${tables.length === 1 ? "" : "s"} y ${totalRows} filas formateadas.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? `Error al generar el Excel: ${err.message}`
          : "Ocurrió un error al generar el archivo Excel (.xlsx). Intentá nuevamente."
      );
    } finally {
      setDownloading(false);
    }
  };

  const resetTool = () => {
    abortRef.current?.abort();
    setFile(null);
    setResult(null);
    setTables([]);
    setActiveTableIdx(0);
    setError(null);
    setDoneMessage(null);
    setEditMode(false);
    setShowAllRows(false);
  };

  const activeTable = tables[activeTableIdx] ?? null;
  const visibleRowLimit = showAllRows ? EXPANDED_PREVIEW_ROWS : DEFAULT_PREVIEW_ROWS;
  const previewRows = activeTable ? activeTable.rows.slice(0, visibleRowLimit) : [];

  // Build merge lookup for faithful HTML table preview
  const mergeLookup = React.useMemo(() => {
    const spans = new Map<string, number>();
    const skipped = new Set<string>();
    if (!activeTable) return { spans, skipped };

    for (const m of activeTable.merges) {
      if (m.endCol > m.startCol) {
        spans.set(`${m.startRow}:${m.startCol}`, m.endCol - m.startCol + 1);
        for (let c = m.startCol + 1; c <= m.endCol; c++) {
          skipped.add(`${m.startRow}:${c}`);
        }
      }
    }
    return { spans, skipped };
  }, [activeTable]);

  const confidenceBadgeClasses = (level: "alta" | "media" | "baja") => {
    if (level === "alta") {
      return "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400";
    }
    if (level === "media") {
      return "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300";
    }
    return "border-red-500/35 bg-red-500/12 text-red-600 dark:text-red-400";
  };

  return (
    <div className="space-y-6">
      {!file ? (
        <div className="space-y-4">
          <FileDropzone
            accept=".pdf,application/pdf"
            onFilesSelected={(files) => files[0] && void handleSelectFile(files[0])}
            title="Arrastrá tu PDF aquí o tocá el botón para subirlo"
            subtitle="Reconstruimos tablas con o sin bordes, facturas, extractos bancarios, PDFs multipágina y documentos escaneados (OCR) directo en tu navegador."
            buttonLabel="Elegir PDF"
            buttonClassName="px-6 py-2.5 text-sm sm:text-base"
            helperText={`Solo archivos .pdf • Hasta ${MAX_EXCEL_FILE_MB} MB • Procesamiento 100% local`}
          />

          {error && (
            <div
              role="alert"
              className="mx-auto flex max-w-2xl items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-500 sm:text-sm"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>
      ) : (
        <Card className="space-y-5 p-4 sm:p-6">
          {/* File header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#217346]/15 text-[#217346] ring-1 ring-[#217346]/30 dark:bg-emerald-500/15 dark:text-emerald-400">
                <FileSpreadsheet className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p
                  className="truncate text-sm font-bold text-foreground"
                  title={file.name}
                >
                  {file.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {formatBytes(file.size)}
                  {result &&
                    ` • ${result.pageCount} pág. • ${tables.length} tabla${tables.length === 1 ? "" : "s"}`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!extracting && (
                <button
                  type="button"
                  onClick={() => {
                    const nextForce = !forceOcr;
                    setForceOcr(nextForce);
                    void runExtraction(file, nextForce);
                  }}
                  title="Volver a analizar forzando OCR en todas las páginas"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    forceOcr
                      ? "border-[#FACC15] bg-[#FACC15]/15 text-foreground"
                      : "border-border bg-background text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <ScanText className="h-3.5 w-3.5" />
                  {forceOcr ? "OCR forzado activo" : "Reprocesar con OCR"}
                </button>
              )}

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={downloading}
                onClick={resetTool}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Elegir otro PDF
              </Button>
            </div>
          </div>

          {/* Progress bar while extracting */}
          {extracting && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 rounded-xl border border-[#217346]/35 bg-[#217346]/[0.07] p-4 dark:border-emerald-500/30 dark:bg-emerald-500/[0.07]"
            >
              <div className="flex items-center justify-between gap-3 text-sm font-bold text-foreground">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#217346] dark:text-emerald-400" />
                  <span>{progress.stage}</span>
                </span>
                <span className="shrink-0 tabular-nums text-[#217346] dark:text-emerald-400">
                  {progress.percent}%
                </span>
              </div>

              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                aria-label={progress.stage}
                className="h-2.5 w-full overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className="h-full rounded-full bg-[#217346] transition-all duration-300 ease-out dark:bg-emerald-500"
                  style={{ width: `${Math.max(4, progress.percent)}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span>
                  {progress.usingOcr
                    ? "Ejecutando OCR en español página por página en tu navegador (sin enviar datos)."
                    : "Analizando coordenadas, líneas vectoriales y estructura de columnas."}
                </span>
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="inline-flex items-center gap-1 font-semibold text-foreground underline-offset-2 hover:underline"
                >
                  <X className="h-3 w-3" />
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* Error state */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs leading-relaxed text-red-500 sm:text-sm"
            >
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Document Extraction Summary Metrics */}
          {result && tables.length > 0 && (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-border bg-background/70 px-3.5 py-2.5">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Tipo de PDF
                </span>
                <span className="mt-0.5 block text-xs font-bold text-foreground sm:text-sm">
                  {DOC_TYPE_LABELS[result.documentType]}
                </span>
              </div>

              <div className="rounded-xl border border-border bg-background/70 px-3.5 py-2.5">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Páginas y regiones
                </span>
                <span className="mt-0.5 block text-xs font-bold text-foreground sm:text-sm">
                  {result.pageCount} pág. • {result.regionsDetected} regiones
                  {result.ocrRegionsProcessed > 0 && (
                    <span className="font-normal text-muted-foreground">
                      {" "}
                      ({result.ocrRegionsProcessed} OCR)
                    </span>
                  )}
                </span>
              </div>

              <div className="rounded-xl border border-border bg-background/70 px-3.5 py-2.5">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Tablas detectadas
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs font-bold text-foreground sm:text-sm">
                  <Layers className="h-3.5 w-3.5 text-[#217346] dark:text-emerald-400" />
                  {tables.length} {tables.length === 1 ? "hoja Excel" : "hojas Excel"}
                </span>
              </div>

              {activeTable && (
                <div className="rounded-xl border border-border bg-background/70 px-3.5 py-2.5">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Indicador de confianza
                  </span>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-bold ${confidenceBadgeClasses(
                        activeTable.quality.level
                      )}`}
                    >
                      {activeTable.quality.confidenceScore}% ({activeTable.quality.level})
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Document-level hybrid notices (e.g. diagrams skipped, duplicates filtered) */}
          {result && result.warnings.length > 0 && tables.length > 0 && (
            <div className="space-y-1.5 rounded-xl border border-border bg-secondary/35 px-3.5 py-2.5 text-xs text-muted-foreground">
              {result.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#CA8A04] dark:text-[#FACC15]" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Multi-table tabs */}
          {tables.length > 1 && (
            <div className="flex flex-wrap items-center gap-2">
              {tables.map((tbl, idx) => {
                const isActive = idx === activeTableIdx;
                return (
                  <button
                    key={tbl.id}
                    type="button"
                    onClick={() => {
                      setActiveTableIdx(idx);
                      setShowAllRows(false);
                    }}
                    className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-bold transition-all ${
                      isActive
                        ? "border-[#217346] bg-[#217346] text-white shadow-sm dark:border-emerald-500 dark:bg-emerald-600"
                        : "border-border bg-background text-muted-foreground hover:border-[#217346]/60 hover:text-foreground"
                    }`}
                  >
                    <Table2 className="h-3.5 w-3.5" />
                    <span>{tbl.name}</span>
                    <span className="opacity-75">
                      ({tbl.rows.length}×{tbl.rows[0]?.length ?? 0})
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Active Table Validation & Quality Diagnostics */}
          {activeTable && (
            <div className="space-y-2.5 rounded-xl border border-border bg-background/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                  <span className="font-semibold text-foreground">
                    Método: {METHOD_LABELS[activeTable.method]}
                  </span>
                  <span>•</span>
                  <span>
                    Completitud:{" "}
                    <strong className="text-foreground">
                      {Math.round(activeTable.quality.metrics.fillRate * 100)}%
                    </strong>
                  </span>
                  <span>•</span>
                  <span>
                    Consistencia de columnas:{" "}
                    <strong className="text-foreground">
                      {Math.round(activeTable.quality.metrics.columnConsistency * 100)}%
                    </strong>
                  </span>
                  {activeTable.quality.metrics.ocrConfidence !== null && (
                    <>
                      <span>•</span>
                      <span>
                        OCR medio:{" "}
                        <strong className="text-foreground">
                          {activeTable.quality.metrics.ocrConfidence}%
                        </strong>
                      </span>
                    </>
                  )}
                </div>
              </div>

              {activeTable.quality.issues.length > 0 && (
                <ul className="space-y-1.5 border-t border-border/60 pt-2.5 text-xs">
                  {activeTable.quality.issues.map((issue, idx) => (
                    <li
                      key={`${issue.code}-${idx}`}
                      className={`flex items-start gap-2 ${
                        issue.severity === "error"
                          ? "text-red-500"
                          : issue.severity === "warning"
                            ? "text-amber-600 dark:text-amber-300"
                            : "text-muted-foreground"
                      }`}
                    >
                      {issue.severity === "info" ? (
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}

              <p className="text-[11px] text-muted-foreground">
                La puntuación de confianza refleja métricas reales de estructura y OCR
                detectadas; no garantiza exactitud del 100%. Podés revisar y corregir
                celdas antes de descargar.
              </p>
            </div>
          )}

          {/* Table Preview + Optional Inline Cell Review */}
          {activeTable && previewRows.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <Table2 className="h-4 w-4 text-[#217346] dark:text-emerald-400" />
                  <span>
                    Vista previa — {activeTable.name}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditMode((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                      editMode
                        ? "border-[#FACC15] bg-[#FACC15]/15 text-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Pencil className="h-3 w-3" />
                    {editMode ? "Terminar edición" : "Corregir celdas"}
                  </button>

                  {activeTable.rows.length > DEFAULT_PREVIEW_ROWS && (
                    <button
                      type="button"
                      onClick={() => setShowAllRows((v) => !v)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <Eye className="h-3 w-3" />
                      {showAllRows
                        ? `Ver primeras ${DEFAULT_PREVIEW_ROWS}`
                        : `Ver más (${Math.min(activeTable.rows.length, EXPANDED_PREVIEW_ROWS)} de ${activeTable.rows.length})`}
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-border bg-background">
                <table className="w-full border-collapse text-left text-xs sm:text-sm">
                  <thead>
                    <tr className="border-b border-border bg-[#217346]/12 dark:bg-emerald-500/12">
                      <th className="w-10 border-r border-border/70 px-2.5 py-2 text-center text-[11px] font-bold text-muted-foreground">
                        #
                      </th>
                      {activeTable.rows[0].map((headerCell, colIdx) => {
                        const colType = activeTable.columnTypes[colIdx] ?? "text";
                        if (
                          activeTable.hasDetectedHeader &&
                          mergeLookup.skipped.has(`0:${colIdx}`)
                        ) {
                          return null;
                        }
                        const colSpan = activeTable.hasDetectedHeader
                          ? mergeLookup.spans.get(`0:${colIdx}`)
                          : undefined;

                        return (
                          <th
                            key={colIdx}
                            colSpan={colSpan}
                            className="whitespace-nowrap border-r border-border/70 px-3 py-2 text-[11px] font-bold text-[#217346] last:border-r-0 dark:text-emerald-400"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span>
                                {activeTable.hasDetectedHeader && headerCell.trim()
                                  ? headerCell
                                  : `Col ${colIdx + 1}`}
                              </span>
                              <span className="rounded bg-background/80 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-muted-foreground">
                                {COL_TYPE_LABELS[colType]}
                              </span>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/70">
                    {previewRows.map((row, rowIdx) => {
                      if (activeTable.hasDetectedHeader && rowIdx === 0) return null;
                      return (
                        <tr
                          key={rowIdx}
                          className="transition-colors hover:bg-secondary/40"
                        >
                          <td className="border-r border-border/70 bg-secondary/20 px-2.5 py-2 text-center text-[11px] font-medium text-muted-foreground">
                            {activeTable.hasDetectedHeader ? rowIdx : rowIdx + 1}
                          </td>
                          {row.map((cell, colIdx) => {
                            if (mergeLookup.skipped.has(`${rowIdx}:${colIdx}`)) {
                              return null;
                            }
                            const colSpan = mergeLookup.spans.get(`${rowIdx}:${colIdx}`);
                            const colType = activeTable.columnTypes[colIdx] ?? "text";
                            const alignRight =
                              colType === "number" ||
                              colType === "currency" ||
                              colType === "percent";

                            return (
                              <td
                                key={colIdx}
                                colSpan={colSpan}
                                className={`max-w-[260px] border-r border-border/60 px-3 py-1.5 text-foreground last:border-r-0 ${
                                  alignRight ? "text-right tabular-nums" : "text-left"
                                }`}
                                title={cell}
                              >
                                {editMode ? (
                                  <input
                                    type="text"
                                    value={cell}
                                    onChange={(e) =>
                                      handleCellEdit(
                                        activeTableIdx,
                                        rowIdx,
                                        colIdx,
                                        e.target.value
                                      )
                                    }
                                    className={`w-full min-w-[80px] rounded border border-border bg-card px-2 py-1 text-xs text-foreground focus:border-[#FACC15] focus:outline-none ${
                                      alignRight ? "text-right" : "text-left"
                                    }`}
                                  />
                                ) : (
                                  <span className="block truncate">
                                    {cell || (
                                      <span className="text-muted-foreground/40">—</span>
                                    )}
                                  </span>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {activeTable.rows.length > visibleRowLimit && (
                <p className="text-right text-[11px] text-muted-foreground">
                  Mostrando {visibleRowLimit} de {activeTable.rows.length} filas en vista
                  previa. El archivo Excel incluirá las {activeTable.rows.length} filas
                  completas.
                </p>
              )}
            </div>
          )}

          {doneMessage && (
            <div className="flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-xs text-emerald-700 dark:text-emerald-400 sm:text-sm">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{doneMessage}</span>
            </div>
          )}

          {/* Excel Green Download Button */}
          {tables.length > 0 && !extracting && (
            <div className="pt-1">
              <Button
                type="button"
                size="lg"
                disabled={downloading || extracting}
                onClick={handleDownloadExcel}
                className="min-h-12 w-full bg-[#217346] text-base text-white shadow-sm shadow-[#217346]/25 hover:bg-[#185C37] focus-visible:ring-[#217346]"
              >
                {downloading ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin" />
                    Generando Excel (.xlsx)…
                  </>
                ) : (
                  <>
                    <Download className="h-5 w-5" />
                    Descargar Excel (.xlsx)
                    {tables.length > 1 ? ` • ${tables.length} hojas` : ""}
                  </>
                )}
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Privacy footer note */}
      <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span>
          Tus archivos no salen de tu dispositivo. Todo se procesa en tu navegador.
        </span>
      </p>
    </div>
  );
}
