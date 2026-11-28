"use client";

import * as React from "react";
import {
  FileText,
  ScanText,
  Download,
  Loader2,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  ShieldCheck,
  Table2,
  Image as ImageIcon,
  Sparkles,
  FileEdit,
  Eye,
} from "lucide-react";
import { FileDropzone } from "@/components/file-dropzone";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { usePendingFile } from "@/context/pending-file-context";
import {
  convertPdfToWordClientSide,
  type ConversionMode,
  type ConversionProgress,
  type PageConversionDecision,
} from "@/lib/pdf-to-word-engine";
import { downloadBlob, formatBytes, stripExtension } from "@/lib/utils";

function formatPageRanges(pages: number[]): string {
  if (pages.length === 0) return "—";
  const sorted = [...pages].sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0];
  let prev = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) {
      prev = sorted[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
      start = sorted[i];
      prev = sorted[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}–${prev}`);
  return ranges.join(", ");
}

export function PdfToWordTool() {
  const { consumePendingFile } = usePendingFile();
  const [file, setFile] = React.useState<File | null>(null);
  const [mode, setMode] = React.useState<ConversionMode>("editable");
  const [preserveImages, setPreserveImages] = React.useState(true);
  const [forceOcr, setForceOcr] = React.useState(false);

  const [processing, setProcessing] = React.useState(false);
  const [progress, setProgress] = React.useState<ConversionProgress>({
    percent: 0,
    message: "Analizando PDF...",
  });
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<{
    blob: Blob;
    filename: string;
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
  } | null>(null);

  const inFlightRef = React.useRef(false);

  const selectFile = React.useCallback((selected: File) => {
    if (inFlightRef.current) return;
    setError(null);
    setResult(null);
    const isPdf =
      selected.type === "application/pdf" ||
      selected.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      setError("Por favor selecciona un archivo con extensión .pdf.");
      return;
    }
    setFile(selected);
  }, []);

  React.useEffect(() => {
    const pending = consumePendingFile();
    if (pending) selectFile(pending);
  }, [consumePendingFile, selectFile]);

  const handleConvert = async () => {
    if (!file || inFlightRef.current) return;
    inFlightRef.current = true;
    setProcessing(true);
    setError(null);
    setResult(null);
    setProgress({ percent: 2, message: "Analizando estructura del PDF..." });

    try {
      const converted = await convertPdfToWordClientSide(file, {
        mode,
        forceOcr: mode === "editable" ? forceOcr : false,
        preserveImages: mode === "fidelity" ? true : preserveImages,
        onProgress: setProgress,
      });

      const suffix = mode === "fidelity" ? "_fidelidad" : "";
      const outFilename = `${stripExtension(file.name)}${suffix}.docx`;
      setResult({
        blob: converted.blob,
        filename: outFilename,
        mode: converted.mode,
        pageCount: converted.pageCount,
        editablePages: converted.editablePages,
        visualPages: converted.visualPages,
        ocrPages: converted.ocrPages,
        textPages: converted.textPages,
        tablesDetected: converted.tablesDetected,
        tablesAsImages: converted.tablesAsImages,
        imagesEmbedded: converted.imagesEmbedded,
        diagramsEmbedded: converted.diagramsEmbedded,
        pageDecisions: converted.pageDecisions,
      });

      downloadBlob(converted.blob, outFilename);
    } catch (err) {
      setError(
        err instanceof Error
          ? `No pudimos convertir el PDF: ${err.message}`
          : "No pudimos convertir este PDF. Verificá que no esté dañado o protegido con contraseña."
      );
    } finally {
      inFlightRef.current = false;
      setProcessing(false);
    }
  };

  return (
    <div className="space-y-6">
      {!file ? (
        <div className="space-y-4">
          <FileDropzone
            accept=".pdf,application/pdf"
            onFilesSelected={(files) => files[0] && selectFile(files[0])}
            title="Elegí o arrastrá tu PDF para convertirlo a Word (.docx)"
            subtitle="Analizamos cada página individualmente para mantener texto y tablas editables en páginas simples/mixtas y alta fidelidad visual en páginas con diagramas complejos."
            buttonLabel="Elegir PDF"
            buttonClassName="px-6 py-2.5 text-sm sm:text-base"
            helperText="100% en tu navegador • Sin límite de servidor • Sin tiempo máximo"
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
        <Card className="mx-auto max-w-2xl space-y-5 p-5 sm:p-6">
          {/* File header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FACC15]/15 text-[#CA8A04] dark:text-[#FACC15]">
                <FileText className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p
                  className="truncate text-sm font-bold text-foreground"
                  title={file.name}
                >
                  {file.name}
                </p>
                <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={processing}
              onClick={() => {
                setFile(null);
                setResult(null);
                setError(null);
              }}
              className="min-h-10"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Cambiar PDF
            </Button>
          </div>

          {/* Two conversion modes: Word Editable vs Word Máxima Fidelidad */}
          <div className="space-y-2.5">
            <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Modo de reconstrucción
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={processing}
                onClick={() => {
                  setMode("editable");
                  setResult(null);
                }}
                className={`flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left transition-all ${
                  mode === "editable"
                    ? "border-[#FACC15] bg-[#FACC15]/10 ring-1 ring-[#FACC15]/40"
                    : "border-border bg-background/70 hover:border-[#FACC15]/50"
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <FileEdit className="h-4 w-4 text-[#CA8A04] dark:text-[#FACC15]" />
                  Word Editable
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                    Recomendado
                  </span>
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  Prioriza texto y tablas editables, conserva imágenes y usa página visual
                  en alta resolución solo en diagramas complejos.
                </span>
              </button>

              <button
                type="button"
                disabled={processing}
                onClick={() => {
                  setMode("fidelity");
                  setResult(null);
                }}
                className={`flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left transition-all ${
                  mode === "fidelity"
                    ? "border-[#FACC15] bg-[#FACC15]/10 ring-1 ring-[#FACC15]/40"
                    : "border-border bg-background/70 hover:border-[#FACC15]/50"
                }`}
              >
                <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                  <Eye className="h-4 w-4 text-[#CA8A04] dark:text-[#FACC15]" />
                  Word Máxima Fidelidad
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  Prioriza la apariencia exacta del PDF original (diseño, gráficos y
                  tablas ilustradas en 240 DPI).
                </span>
              </button>
            </div>
          </div>

          {/* Options specific to Editable mode */}
          {mode === "editable" && (
            <div className="space-y-3">
              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-background/70 p-4 transition-colors hover:border-[#FACC15]/60">
                <div className="flex items-start gap-3">
                  <ImageIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#CA8A04] dark:text-[#FACC15]" />
                  <div>
                    <p className="text-sm font-bold text-foreground">
                      Conservar imágenes, diagramas y páginas complejas
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      Extrae fotos y gráficos respetando proporciones y orden de lectura;
                      si una página o tabla es demasiado compleja, la conserva visualmente
                      sin romper el diseño.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={preserveImages}
                  disabled={processing}
                  onChange={(e) => setPreserveImages(e.target.checked)}
                  className="mt-1 h-5 w-5 shrink-0 accent-[#FACC15]"
                />
              </label>

              <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-border bg-background/70 p-4 transition-colors hover:border-[#FACC15]/60">
                <div className="flex items-start gap-3">
                  <ScanText className="mt-0.5 h-5 w-5 shrink-0 text-[#CA8A04] dark:text-[#FACC15]" />
                  <div>
                    <p className="text-sm font-bold text-foreground">
                      Forzar OCR en todas las páginas (Español)
                    </p>
                    <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                      Por defecto detectamos automáticamente si cada página es texto o
                      escaneo/foto. Activá esta opción solo si querés leer todas las
                      páginas con OCR a 200 DPI.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={forceOcr}
                  disabled={processing}
                  onChange={(e) => setForceOcr(e.target.checked)}
                  className="mt-1 h-5 w-5 shrink-0 accent-[#FACC15]"
                />
              </label>
            </div>
          )}

          {/* Real Progress Bar */}
          {processing && (
            <div
              role="status"
              aria-live="polite"
              className="space-y-3 rounded-xl border border-[#FACC15]/40 bg-[#FACC15]/[0.08] p-4"
            >
              <div className="flex items-center justify-between gap-3 text-sm font-bold text-foreground">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#CA8A04] dark:text-[#FACC15]" />
                  <span>{progress.message}</span>
                </span>
                <span className="shrink-0 tabular-nums text-[#CA8A04] dark:text-[#FACC15]">
                  {progress.percent}%
                </span>
              </div>

              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress.percent}
                aria-label={progress.message}
                className="h-3 w-full overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className="h-full rounded-full bg-[#FACC15] transition-all duration-300 ease-out"
                  style={{ width: `${Math.max(3, progress.percent)}%` }}
                />
              </div>

              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Evaluando cada página de forma independiente en tu dispositivo (sin subir
                archivos ni límite de tiempo).
              </p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-500 sm:text-sm"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {result && (
            <div className="space-y-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
              <div className="flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-400 sm:text-sm">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="font-bold">¡Conversión completada en tu dispositivo!</p>
                  <p className="truncate">
                    {result.filename} ({formatBytes(result.blob.size)})
                  </p>

                  {/* Transparent breakdown: which pages are editable vs visual */}
                  <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                    <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold">
                      {result.pageCount} pág.
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold">
                      <FileEdit className="h-3 w-3" />
                      {result.editablePages.length} editable
                      {result.editablePages.length === 1 ? "" : "s"}
                      {result.editablePages.length > 0
                        ? ` (Págs. ${formatPageRanges(result.editablePages)})`
                        : ""}
                    </span>
                    {result.visualPages.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-800 dark:text-amber-300">
                        <Sparkles className="h-3 w-3" />
                        {result.visualPages.length} visual
                        {result.visualPages.length === 1 ? "" : "es"} 240 DPI (Págs.{" "}
                        {formatPageRanges(result.visualPages)})
                      </span>
                    )}
                    {result.tablesDetected > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold">
                        <Table2 className="h-3 w-3" />
                        {result.tablesDetected} tabla
                        {result.tablesDetected === 1 ? "" : "s"} editable
                        {result.tablesDetected === 1 ? "" : "s"}
                      </span>
                    )}
                    {result.tablesAsImages > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-800 dark:text-amber-300">
                        <Table2 className="h-3 w-3" />
                        {result.tablesAsImages} tabla
                        {result.tablesAsImages === 1 ? "" : "s"} como imagen
                      </span>
                    )}
                    {result.imagesEmbedded + result.diagramsEmbedded > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 font-semibold">
                        <ImageIcon className="h-3 w-3" />
                        {result.imagesEmbedded + result.diagramsEmbedded} gráfico
                        {result.imagesEmbedded + result.diagramsEmbedded === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>

                  {/* Per-page detail */}
                  {result.pageDecisions.length > 0 && (
                    <details className="pt-1.5 text-[11px] text-foreground/80">
                      <summary className="cursor-pointer font-semibold text-emerald-700 hover:underline dark:text-emerald-400">
                        Ver detalle página por página
                      </summary>
                      <ul className="mt-2 space-y-1 rounded-lg border border-border/60 bg-background/80 p-2.5">
                        {result.pageDecisions.map((d) => (
                          <li
                            key={d.pageNumber}
                            className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/40 pb-1 last:border-b-0 last:pb-0"
                          >
                            <span className="font-semibold">
                              Pág. {d.pageNumber} ·{" "}
                              {d.isEditable ? "Editable" : "Imagen alta resolución"} (
                              {Math.round(d.confidence * 100)}%)
                            </span>
                            <span className="text-muted-foreground">
                              {d.reasons[0] ?? d.category}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  type="button"
                  size="lg"
                  className="min-h-12 flex-1 text-base"
                  onClick={() => downloadBlob(result.blob, result.filename)}
                >
                  <Download className="h-5 w-5" />
                  Descargar Word (.docx)
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="min-h-12"
                  onClick={() => {
                    setMode(mode === "editable" ? "fidelity" : "editable");
                    setResult(null);
                  }}
                >
                  Probar modo {mode === "editable" ? "Fidelidad" : "Editable"}
                </Button>
              </div>
            </div>
          )}

          {!result && (
            <Button
              type="button"
              size="lg"
              className="min-h-12 w-full text-base"
              disabled={processing}
              aria-busy={processing}
              onClick={handleConvert}
            >
              {processing ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" />
                  {progress.message} ({progress.percent}%)
                </>
              ) : (
                <>
                  <Download className="h-5 w-5" />
                  Convertir a Word (
                  {mode === "fidelity" ? "Máxima Fidelidad" : "Editable"})
                </>
              )}
            </Button>
          )}
        </Card>
      )}

      <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        <span>
          Tus archivos nunca salen de tu celular o PC. Todo el análisis, clasificación y
          armado del Word ocurren localmente.
        </span>
      </p>
    </div>
  );
}
