"use client";

import * as React from "react";
import {
  Search,
  Replace,
  ChevronLeft,
  ChevronRight,
  Undo2,
  RotateCcw,
  Columns2,
  Eye,
  Trash2,
  Download,
  Loader2,
  RefreshCw,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  MousePointerClick,
  Type,
  X,
} from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { FileDropzone } from "@/components/file-dropzone";
import { Button } from "@/components/ui/button";
import { Card, Input } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { usePendingFile } from "@/context/pending-file-context";
import { loadPdfJsDocument, renderPdfPageToDataUrl } from "@/lib/pdf-client";
import { downloadBlob, stripExtension } from "@/lib/utils";
import {
  applyModificationsToPdfBytes,
  evaluateReplacementOverflow,
  extractAllPagesEditableModel,
  findTextMatchesInPages,
  formatPagesSummary,
  wordToReplacementTarget,
  type EditableWord,
  type ExtractedPageModel,
  type ModificationEntry,
  type OverflowCheckResult,
  type ReplacementFitMode,
  type TextReplacementTarget,
} from "@/lib/pdf-modifier/engine";

interface PendingOverflowDecision {
  searchText: string;
  replaceText: string;
  scope: "single" | "page" | "all";
  targets: TextReplacementTarget[];
  overflow: OverflowCheckResult;
}

export function ModifyPdfTool() {
  const { consumePendingFile } = usePendingFile();

  // Original & live modified PDF state
  const [file, setFile] = React.useState<File | null>(null);
  const [originalBytes, setOriginalBytes] = React.useState<Uint8Array | null>(null);
  const [modifiedBytes, setModifiedBytes] = React.useState<Uint8Array | null>(null);
  const [originalProxy, setOriginalProxy] = React.useState<PDFDocumentProxy | null>(null);
  const [modifiedProxy, setModifiedProxy] = React.useState<PDFDocumentProxy | null>(null);

  const [numPages, setNumPages] = React.useState(0);
  const [currentPage, setCurrentPage] = React.useState(1);
  const [pageModels, setPageModels] = React.useState<ExtractedPageModel[]>([]);
  const [analyzingMsg, setAnalyzingMsg] = React.useState<string | null>(null);

  // Page preview images
  const [modifiedPreview, setModifiedPreview] = React.useState<{
    dataUrl: string;
    width: number;
    height: number;
  } | null>(null);
  const [originalPreview, setOriginalPreview] = React.useState<{
    dataUrl: string;
    width: number;
    height: number;
  } | null>(null);
  const [renderingPreview, setRenderingPreview] = React.useState(false);

  // Controls state
  const [searchText, setSearchText] = React.useState("");
  const [replaceText, setReplaceText] = React.useState("");
  const [replaceScope, setReplaceScope] = React.useState<"page" | "all">("all");
  const [selectedWord, setSelectedWord] = React.useState<EditableWord | null>(null);
  const [wordNewText, setWordNewText] = React.useState("");

  // Compare mode ("Antes / Después")
  const [compareMode, setCompareMode] = React.useState(false);

  // Non-destructive history of modifications
  const [modifications, setModifications] = React.useState<ModificationEntry[]>([]);
  const [applying, setApplying] = React.useState(false);

  // Overflow confirmation modal (Mejora 3)
  const [pendingOverflow, setPendingOverflow] =
    React.useState<PendingOverflowDecision | null>(null);

  // Status feedback
  const [error, setError] = React.useState<string | null>(null);
  const [doneMessage, setDoneMessage] = React.useState<string | null>(null);

  const wordInputRef = React.useRef<HTMLInputElement>(null);
  const originalProxyRef = React.useRef<PDFDocumentProxy | null>(null);
  const modifiedProxyRef = React.useRef<PDFDocumentProxy | null>(null);
  const skipNextRebuildRef = React.useRef(false);

  const resetAllState = React.useCallback(() => {
    originalProxyRef.current?.destroy();
    originalProxyRef.current = null;
    modifiedProxyRef.current?.destroy();
    modifiedProxyRef.current = null;
    setOriginalProxy(null);
    setModifiedProxy(null);
    setFile(null);
    setOriginalBytes(null);
    setModifiedBytes(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageModels([]);
    setModifiedPreview(null);
    setOriginalPreview(null);
    setSearchText("");
    setReplaceText("");
    setSelectedWord(null);
    setWordNewText("");
    setModifications([]);
    setCompareMode(false);
    setPendingOverflow(null);
    setError(null);
    setDoneMessage(null);
    setAnalyzingMsg(null);
  }, []);

  const loadFile = React.useCallback(async (selected: File) => {
    setError(null);
    setDoneMessage(null);
    setPendingOverflow(null);
    setSelectedWord(null);
    setWordNewText("");
    setSearchText("");
    setReplaceText("");
    setModifications([]);
    setCompareMode(false);
    setAnalyzingMsg("Cargando PDF y analizando tipografía original...");

    try {
      const rawBuf = await selected.arrayBuffer();
      const bytes = new Uint8Array(rawBuf);
      const docOrig = await loadPdfJsDocument(bytes);
      const docMod = await loadPdfJsDocument(bytes);

      setFile(selected);
      setNumPages(docOrig.numPages);
      setCurrentPage(1);

      const models = await extractAllPagesEditableModel(docOrig, (curr, total) => {
        setAnalyzingMsg(
          `Detectando texto, fuentes y colores (página ${curr} de ${total})...`
        );
      });

      originalProxyRef.current?.destroy();
      originalProxyRef.current = docOrig;
      modifiedProxyRef.current?.destroy();
      modifiedProxyRef.current = docMod;

      skipNextRebuildRef.current = true;
      setOriginalProxy(docOrig);
      setModifiedProxy(docMod);
      setOriginalBytes(bytes);
      setModifiedBytes(bytes.slice(0));
      setPageModels(models);

      const totalWords = models.reduce((sum, p) => sum + p.words.length, 0);
      if (totalWords === 0) {
        setError(
          "Este PDF no contiene texto seleccionable (puede ser un escaneo de imagen). Solo se pueden editar palabras en PDFs con texto embebido."
        );
      }
    } catch {
      setError(
        "No se pudo abrir este PDF. Verificá que no esté cifrado con contraseña o dañado."
      );
    } finally {
      setAnalyzingMsg(null);
    }
  }, []);

  React.useEffect(() => {
    const pending = consumePendingFile();
    if (pending) loadFile(pending);
  }, [consumePendingFile, loadFile]);

  // Destroy PDF.js proxies only when unmounting the tool
  React.useEffect(() => {
    return () => {
      originalProxyRef.current?.destroy();
      modifiedProxyRef.current?.destroy();
    };
  }, []);

  // Rebuild modified PDF bytes & preview proxy whenever modifications list changes
  React.useEffect(() => {
    if (!originalBytes) return;
    if (skipNextRebuildRef.current) {
      skipNextRebuildRef.current = false;
      return;
    }
    let cancelled = false;

    const rebuild = async () => {
      setApplying(true);
      try {
        const nextBytes = await applyModificationsToPdfBytes(
          originalBytes,
          modifications
        );
        if (cancelled) return;
        const nextProxy = await loadPdfJsDocument(nextBytes);
        if (cancelled) {
          nextProxy.destroy();
          return;
        }
        modifiedProxyRef.current?.destroy();
        modifiedProxyRef.current = nextProxy;
        setModifiedBytes(nextBytes);
        setModifiedProxy(nextProxy);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "No se pudieron aplicar las modificaciones al PDF."
          );
        }
      } finally {
        if (!cancelled) setApplying(false);
      }
    };

    rebuild();
    return () => {
      cancelled = true;
    };
  }, [originalBytes, modifications]);

  // Render preview of current page (modified, and original when in Antes/Después mode)
  React.useEffect(() => {
    if (!modifiedProxy || !originalProxy) return;
    let cancelled = false;
    setRenderingPreview(true);

    const maxW = compareMode ? 540 : 820;

    Promise.all([
      renderPdfPageToDataUrl(modifiedProxy, currentPage, {
        maxWidth: maxW,
        format: "image/png",
      }),
      compareMode
        ? renderPdfPageToDataUrl(originalProxy, currentPage, {
            maxWidth: maxW,
            format: "image/png",
          })
        : Promise.resolve(null),
    ])
      .then(([modRes, origRes]) => {
        if (cancelled) return;
        setModifiedPreview(modRes);
        if (origRes) setOriginalPreview(origRes);
      })
      .catch(() => {
        if (!cancelled) setError("Error al renderizar la vista previa de la página.");
      })
      .finally(() => {
        if (!cancelled) setRenderingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [modifiedProxy, originalProxy, currentPage, compareMode]);

  // Live matches for "Buscar"
  const liveSearchMatches = React.useMemo(() => {
    if (!searchText.trim() || pageModels.length === 0) return [];
    return findTextMatchesInPages(pageModels, searchText, {
      scope: replaceScope,
      currentPage,
    });
  }, [pageModels, searchText, replaceScope, currentPage]);

  const currentPageModel = React.useMemo(
    () => pageModels.find((p) => p.pageNumber === currentPage) ?? null,
    [pageModels, currentPage]
  );

  // Highlight active search matches on current page
  const currentPageSearchHighlights = React.useMemo(
    () => liveSearchMatches.filter((m) => m.pageNumber === currentPage),
    [liveSearchMatches, currentPage]
  );

  // Commit a modification entry after overflow check (or user decision)
  const commitModification = React.useCallback(
    (
      search: string,
      replace: string,
      scope: "single" | "page" | "all",
      targets: TextReplacementTarget[],
      fitMode: ReplacementFitMode
    ) => {
      const pagesAffected = Array.from(
        new Set(targets.map((t) => t.pageNumber))
      ).sort((a, b) => a - b);
      const anyApprox = targets.some((t) => t.fontMeta.isApproximate);
      const sampleFont = targets[0]?.fontMeta;

      const entry: ModificationEntry = {
        id: `mod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        searchText: search,
        replaceText: replace,
        scope,
        fitMode,
        occurrences: targets,
        pagesAffected,
        isApproximateFont: anyApprox,
        detectedFontLabel: sampleFont
          ? `${sampleFont.cleanName} ${Math.round(sampleFont.fontSize)}pt`
          : "Helvetica",
        createdAt: Date.now(),
      };

      setModifications((prev) => [...prev, entry]);
      setPendingOverflow(null);
      setError(null);

      const countText =
        targets.length === 1 ? "1 vez" : `${targets.length} veces`;
      setDoneMessage(
        `Reemplazo aplicado: "${search}" → "${replace}" (${countText}, ${formatPagesSummary(pagesAffected)}).`
      );
    },
    []
  );

  // Handle "Buscar y Reemplazar" submit
  const handleSearchAndReplace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDoneMessage(null);

    const query = searchText.trim();
    if (!query) {
      setError("Escribí el texto que querés buscar en el PDF.");
      return;
    }

    const targets = findTextMatchesInPages(pageModels, query, {
      scope: replaceScope,
      currentPage,
    });

    if (targets.length === 0) {
      setError(
        replaceScope === "page"
          ? `No se encontró "${query}" en la página ${currentPage}. Probá cambiar a "En todas las páginas".`
          : `No se encontró "${query}" en ninguna página del PDF.`
      );
      return;
    }

    const overflow = await evaluateReplacementOverflow(targets, replaceText);
    if (overflow.hasSevereOverflow) {
      setPendingOverflow({
        searchText: query,
        replaceText,
        scope: replaceScope,
        targets,
        overflow,
      });
      return;
    }

    commitModification(query, replaceText, replaceScope, targets, "auto");
  };

  // Handle clicking a word directly in the PDF preview
  const handleClickWord = (word: EditableWord) => {
    setSelectedWord(word);
    setWordNewText(word.text);
    setError(null);
    setDoneMessage(null);
    setTimeout(() => {
      wordInputRef.current?.focus();
      wordInputRef.current?.select();
    }, 30);
  };

  // Apply direct clicked-word edit
  const handleApplyWordEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWord) return;
    setError(null);
    setDoneMessage(null);

    if (wordNewText === selectedWord.text) {
      setSelectedWord(null);
      return;
    }

    const targets = [wordToReplacementTarget(selectedWord)];
    const overflow = await evaluateReplacementOverflow(targets, wordNewText);
    if (overflow.hasSevereOverflow) {
      setPendingOverflow({
        searchText: selectedWord.text,
        replaceText: wordNewText,
        scope: "single",
        targets,
        overflow,
      });
      return;
    }

    commitModification(selectedWord.text, wordNewText, "single", targets, "auto");
    setSelectedWord(null);
  };

  const handleUndoLast = () => {
    if (modifications.length === 0) return;
    setModifications((prev) => prev.slice(0, -1));
    setDoneMessage("Se deshizo el último cambio.");
    setError(null);
  };

  const handleRemoveModification = (id: string) => {
    setModifications((prev) => prev.filter((m) => m.id !== id));
    setDoneMessage("Cambio eliminado sin afectar el resto de las modificaciones.");
    setError(null);
  };

  const handleResetDocument = () => {
    if (modifications.length === 0) return;
    setModifications([]);
    setSelectedWord(null);
    setPendingOverflow(null);
    setDoneMessage("Se restableció el PDF original sin modificaciones.");
    setError(null);
  };

  const handleDownloadModifiedPdf = () => {
    if (!file || !modifiedBytes) return;
    downloadBlob(
      new Blob([new Uint8Array(modifiedBytes)], { type: "application/pdf" }),
      `${stripExtension(file.name)}_modificado.pdf`
    );
    setDoneMessage(
      `PDF modificado descargado (${modifications.length} cambio${modifications.length === 1 ? "" : "s"} aplicado${modifications.length === 1 ? "" : "s"}).`
    );
  };

  // Active typography preview (either clicked word or first live search match)
  const activeTypographySample =
    selectedWord?.fontMeta ?? liveSearchMatches[0]?.fontMeta ?? null;

  const anyApproximateInHistory = modifications.some((m) => m.isApproximateFont);

  return (
    <div className="space-y-6">
      {!file ? (
        <FileDropzone
          accept=".pdf,application/pdf"
          onFilesSelected={(files) => files[0] && loadFile(files[0])}
          title="Subí el PDF que querés modificar"
          subtitle="Editá palabras, títulos, valores o fechas directamente sobre el PDF original manteniendo su diseño y tipografía."
          helperText="Edición directa 100% local • Tu documento nunca abandona tu dispositivo"
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left Panel: Search & Replace + Direct Word Editor + Change History */}
          <Card className="space-y-5 p-5 lg:col-span-5">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-foreground">
                  1. Modificar texto del PDF
                </h2>
                <p className="truncate text-xs text-muted-foreground" title={file.name}>
                  {file.name} • {numPages} pág.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetAllState}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Otro PDF
              </Button>
            </div>

            {analyzingMsg && (
              <div className="flex items-center gap-2 rounded-xl border border-[#FACC15]/40 bg-[#FACC15]/10 p-3 text-xs font-medium text-foreground">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#CA8A04] dark:text-[#FACC15]" />
                {analyzingMsg}
              </div>
            )}

            {/* Selected word quick editor (when user clicks a word in the preview) */}
            {selectedWord && (
              <form
                onSubmit={handleApplyWordEdit}
                className="space-y-3 rounded-xl border border-[#FACC15]/60 bg-[#FACC15]/[0.07] p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
                    <MousePointerClick className="h-3.5 w-3.5 text-[#CA8A04] dark:text-[#FACC15]" />
                    Palabra seleccionada (Pág. {selectedWord.pageNumber})
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedWord(null)}
                    aria-label="Cerrar edición de palabra"
                    className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="text-xs text-muted-foreground">
                    Original:{" "}
                    <span className="font-semibold text-foreground">
                      &ldquo;{selectedWord.text}&rdquo;
                    </span>
                  </div>
                  <Input
                    ref={wordInputRef}
                    value={wordNewText}
                    onChange={(e) => setWordNewText(e.target.value)}
                    placeholder="Escribí el nuevo texto..."
                    aria-label="Nuevo texto para la palabra seleccionada"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" size="sm" disabled={applying}>
                    <Replace className="h-3.5 w-3.5" />
                    Reemplazar esta palabra
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearchText(selectedWord.text);
                      setReplaceText(wordNewText);
                      setSelectedWord(null);
                    }}
                  >
                    Usar en Buscar/Reemplazar
                  </Button>
                </div>
              </form>
            )}

            {/* Search & Replace Form */}
            <form onSubmit={handleSearchAndReplace} className="space-y-3.5">
              <div className="space-y-1.5">
                <label
                  htmlFor="pdf-mod-search"
                  className="block text-xs font-semibold text-foreground"
                >
                  Buscar:
                </label>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="pdf-mod-search"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="Texto viejo (palabra, título, valor o fecha)"
                    className="pl-9"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="pdf-mod-replace"
                  className="block text-xs font-semibold text-foreground"
                >
                  Reemplazar por:
                </label>
                <Input
                  id="pdf-mod-replace"
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  placeholder="Texto nuevo"
                />
              </div>

              {/* Scope selector: Solo en esta página / En todas las páginas */}
              <div className="space-y-1.5">
                <span className="block text-xs font-semibold text-muted-foreground">
                  Alcance del reemplazo:
                </span>
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-secondary p-1">
                  <button
                    type="button"
                    onClick={() => setReplaceScope("page")}
                    className={`rounded-lg py-2 text-xs font-bold transition-all ${
                      replaceScope === "page"
                        ? "bg-[#FACC15] text-[#0A0A0A]"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    Solo en esta página ({currentPage})
                  </button>
                  <button
                    type="button"
                    onClick={() => setReplaceScope("all")}
                    className={`rounded-lg py-2 text-xs font-bold transition-all ${
                      replaceScope === "all"
                        ? "bg-[#FACC15] text-[#0A0A0A]"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    En todas las páginas
                  </button>
                </div>
              </div>

              {/* Live matches badge */}
              {searchText.trim() && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-background/70 px-3 py-2 text-xs">
                  {liveSearchMatches.length > 0 ? (
                    <>
                      <span className="font-medium text-foreground">
                        {liveSearchMatches.length}{" "}
                        {liveSearchMatches.length === 1
                          ? "coincidencia"
                          : "coincidencias"}
                      </span>
                      <span className="text-muted-foreground">
                        {formatPagesSummary(
                          liveSearchMatches.map((m) => m.pageNumber)
                        )}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      Sin coincidencias en{" "}
                      {replaceScope === "page"
                        ? `la página ${currentPage}`
                        : "el documento"}
                    </span>
                  )}
                </div>
              )}

              {/* Detected Typography Card */}
              {activeTypographySample && (
                <div className="space-y-2 rounded-xl border border-border bg-background/60 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-bold text-foreground">
                      <Type className="h-3.5 w-3.5 text-[#CA8A04] dark:text-[#FACC15]" />
                      Tipografía detectada
                    </span>
                    {activeTypographySample.isApproximate && (
                      <Badge variant="server" className="text-[10px]">
                        Fuente aproximada
                      </Badge>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <div className="truncate" title={activeTypographySample.cleanName}>
                      Fuente:{" "}
                      <strong className="text-foreground">
                        {activeTypographySample.cleanName}
                      </strong>
                    </div>
                    <div>
                      Tamaño:{" "}
                      <strong className="text-foreground">
                        {activeTypographySample.fontSize.toFixed(1)} pt
                      </strong>
                    </div>
                    <div>
                      Estilo:{" "}
                      <strong className="text-foreground">
                        {activeTypographySample.isBold ? "Negrita" : "Normal"}
                        {activeTypographySample.isItalic ? " • Cursiva" : ""}
                      </strong>
                    </div>
                    <div className="flex items-center gap-2">
                      Color:
                      <span
                        className="inline-block h-3.5 w-3.5 rounded-full border border-border"
                        style={{
                          backgroundColor: activeTypographySample.textColorHex,
                        }}
                        title={`Texto ${activeTypographySample.textColorHex}`}
                      />
                      <span
                        className="inline-block h-3.5 w-3.5 rounded border border-border"
                        style={{
                          backgroundColor: activeTypographySample.bgColorHex,
                        }}
                        title={`Fondo ${activeTypographySample.bgColorHex}`}
                      />
                    </div>
                  </div>
                  {activeTypographySample.isApproximate && (
                    <p className="text-[11px] text-amber-600 dark:text-amber-400">
                      Fuente aproximada: se usará{" "}
                      <strong>{activeTypographySample.familyLabel}</strong> como
                      equivalente más cercano a &ldquo;
                      {activeTypographySample.cleanName}&rdquo;.
                    </p>
                  )}
                </div>
              )}

              <Button
                type="submit"
                className="w-full"
                disabled={
                  applying || Boolean(analyzingMsg) || !searchText.trim()
                }
              >
                {applying ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Aplicando...
                  </>
                ) : (
                  <>
                    <Replace className="h-4 w-4" />
                    Reemplazar{" "}
                    {liveSearchMatches.length > 0
                      ? `(${liveSearchMatches.length})`
                      : ""}
                  </>
                )}
              </Button>
            </form>

            {/* Change History List (Mejora 1 & Mejora 2) */}
            <div className="space-y-2.5 border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-foreground">
                  Cambios realizados ({modifications.length})
                </p>
                {modifications.length > 0 && (
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleUndoLast}
                      title="Deshacer último cambio"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      Deshacer
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleResetDocument}
                      title="Volver al PDF original"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restablecer todo
                    </Button>
                  </div>
                )}
              </div>

              {anyApproximateInHistory && (
                <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    <strong>Fuente aproximada:</strong> algunos reemplazos usan la
                    tipografía más parecida disponible al original.
                  </span>
                </div>
              )}

              {modifications.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border bg-background/40 px-3 py-4 text-center text-xs text-muted-foreground">
                  Todavía no realizaste cambios. Buscá un texto arriba o hacé clic
                  sobre cualquier palabra en la vista previa.
                </p>
              ) : (
                <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                  {modifications.map((mod) => {
                    const countLabel =
                      mod.occurrences.length === 1
                        ? "1 vez"
                        : `${mod.occurrences.length} veces`;
                    const pagesLabel = formatPagesSummary(mod.pagesAffected);
                    return (
                      <div
                        key={mod.id}
                        className="flex items-start justify-between gap-2 rounded-xl border border-border bg-background px-3 py-2.5 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (mod.pagesAffected[0]) {
                              setCurrentPage(mod.pagesAffected[0]);
                            }
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="font-semibold text-foreground break-words">
                            {mod.searchText} → {mod.replaceText || "(vacío)"}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span>
                              ({countLabel}, {pagesLabel})
                            </span>
                            {mod.isApproximateFont && (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                                Fuente aproximada
                              </span>
                            )}
                            {mod.fitMode === "shrink" && (
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium">
                                Achicado
                              </span>
                            )}
                            {mod.fitMode === "two-lines" && (
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium">
                                2 líneas
                              </span>
                            )}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveModification(mod.id)}
                          title="Deshacer este cambio"
                          aria-label={`Eliminar cambio ${mod.searchText} por ${mod.replaceText}`}
                          className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {error && (
              <div className="flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-500">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {doneMessage && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{doneMessage}</span>
              </div>
            )}

            {/* Final Download CTA */}
            <Button
              type="button"
              size="lg"
              className="w-full"
              disabled={!modifiedBytes || applying || Boolean(analyzingMsg)}
              onClick={handleDownloadModifiedPdf}
            >
              {applying ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Actualizando PDF...
                </>
              ) : (
                <>
                  <Download className="h-4 w-4" />
                  Descargar PDF modificado
                </>
              )}
            </Button>
          </Card>

          {/* Right Panel: Interactive PDF Preview & Before / After Comparison */}
          <Card className="flex flex-col p-5 lg:col-span-7">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div>
                <h2 className="text-sm font-bold text-foreground">
                  {compareMode
                    ? "2. Comparación Antes / Después"
                    : "2. Vista previa interactiva"}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {compareMode
                    ? "Compará el PDF original con tus cambios sin perder ninguna edición."
                    : "Hacé clic sobre cualquier palabra del documento para editarla directamente."}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant={compareMode ? "default" : "outline"}
                  size="sm"
                  onClick={() => setCompareMode((v) => !v)}
                >
                  {compareMode ? (
                    <>
                      <Eye className="h-3.5 w-3.5" />
                      Volver a editar
                    </>
                  ) : (
                    <>
                      <Columns2 className="h-3.5 w-3.5" />
                      Antes / Después
                    </>
                  )}
                </Button>

                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    disabled={currentPage <= 1}
                    onClick={() => {
                      setSelectedWord(null);
                      setCurrentPage((p) => Math.max(1, p - 1));
                    }}
                    aria-label="Página anterior"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </Button>
                  <span className="min-w-[78px] text-center text-xs font-bold">
                    Pág. {currentPage} / {numPages}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    disabled={currentPage >= numPages}
                    onClick={() => {
                      setSelectedWord(null);
                      setCurrentPage((p) => Math.min(numPages, p + 1));
                    }}
                    aria-label="Página siguiente"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>

            <div className="flex flex-1 items-start justify-center overflow-auto rounded-xl bg-zinc-900/10 p-4 dark:bg-black/40">
              {renderingPreview || !modifiedPreview ? (
                <div className="flex items-center gap-2 py-20 text-sm text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin text-[#FACC15]" />
                  Renderizando vista previa...
                </div>
              ) : compareMode ? (
                /* Side-by-side Antes / Después view */
                <div className="grid w-full gap-4 md:grid-cols-2">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Badge variant="outline">Antes (Original)</Badge>
                      <span className="text-[11px] text-muted-foreground">
                        Página {currentPage}
                      </span>
                    </div>
                    <div className="overflow-hidden rounded-lg border border-border bg-white shadow-lg">
                      {originalPreview ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={originalPreview.dataUrl}
                          alt={`Original página ${currentPage}`}
                          draggable={false}
                          className="block h-auto w-full"
                        />
                      ) : null}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Badge variant="default">
                        Después ({modifications.length}{" "}
                        {modifications.length === 1 ? "cambio" : "cambios"})
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        Página {currentPage}
                      </span>
                    </div>
                    <div className="overflow-hidden rounded-lg border-2 border-[#FACC15]/70 bg-white shadow-lg">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={modifiedPreview.dataUrl}
                        alt={`Modificado página ${currentPage}`}
                        draggable={false}
                        className="block h-auto w-full"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                /* Single Interactive Page Preview with clickable word overlays */
                <div
                  className="relative inline-block select-none shadow-2xl"
                  style={{ maxWidth: "100%" }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={modifiedPreview.dataUrl}
                    alt={`Vista previa página ${currentPage}`}
                    draggable={false}
                    className="block max-h-[700px] w-auto rounded border border-border bg-white"
                  />

                  {/* Search highlights layer */}
                  {currentPageSearchHighlights.map((m, idx) => (
                    <div
                      key={`hl-${idx}`}
                      style={{
                        left: `${m.xPct * 100}%`,
                        top: `${m.yPct * 100}%`,
                        width: `${m.wPct * 100}%`,
                        height: `${m.hPct * 100}%`,
                      }}
                      className="pointer-events-none absolute rounded-sm bg-[#FACC15]/35 ring-1 ring-[#CA8A04]"
                    />
                  ))}

                  {/* Clickable words overlay */}
                  {currentPageModel?.words.map((word) => {
                    const isSelected = selectedWord?.id === word.id;
                    return (
                      <button
                        key={word.id}
                        type="button"
                        onClick={() => handleClickWord(word)}
                        title={`Clic para editar "${word.text}" (${word.fontMeta.cleanName} ${Math.round(word.fontMeta.fontSize)}pt)`}
                        style={{
                          left: `${word.xPct * 100}%`,
                          top: `${word.yPct * 100}%`,
                          width: `${word.wPct * 100}%`,
                          height: `${word.hPct * 100}%`,
                        }}
                        className={`absolute cursor-pointer rounded-[2px] transition-colors ${
                          isSelected
                            ? "bg-[#FACC15]/40 ring-2 ring-[#FACC15]"
                            : "bg-transparent hover:bg-[#FACC15]/25 hover:ring-1 hover:ring-[#FACC15]"
                        }`}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Overflow Warning Modal (Mejora 3: Aviso si rompe el diseño) */}
      {pendingOverflow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="overflow-warning-title"
          onClick={() => setPendingOverflow(null)}
        >
          <div
            className="w-full max-w-lg animate-fade-up rounded-2xl border border-border bg-card p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h3
                    id="overflow-warning-title"
                    className="text-base font-extrabold text-foreground"
                  >
                    Aviso de ajuste de diseño
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    &ldquo;{pendingOverflow.searchText}&rdquo; → &ldquo;
                    {pendingOverflow.replaceText}&rdquo;
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingOverflow(null)}
                aria-label="Cerrar aviso"
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-foreground">
              Esta palabra es mucho más larga y puede pisar el texto. ¿Querés que la
              achique automáticamente o que la deje en 2 líneas?
            </p>

            <div className="mt-3 rounded-xl border border-border bg-background/70 px-3.5 py-2.5 text-xs text-muted-foreground">
              Espacio disponible aproximado:{" "}
              <strong className="text-foreground">
                {pendingOverflow.overflow.sampleAvailableWidth} pt
              </strong>{" "}
              • Ancho estimado del texto nuevo:{" "}
              <strong className="text-amber-600 dark:text-amber-400">
                {pendingOverflow.overflow.sampleNewWidth} pt
              </strong>{" "}
              ({pendingOverflow.overflow.affectedCount}{" "}
              {pendingOverflow.overflow.affectedCount === 1
                ? "ubicación afectada"
                : "ubicaciones afectadas"}
              )
            </div>

            <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setPendingOverflow(null)}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  const p = pendingOverflow;
                  commitModification(
                    p.searchText,
                    p.replaceText,
                    p.scope,
                    p.targets,
                    "two-lines"
                  );
                  setSelectedWord(null);
                }}
              >
                Dejar en 2 líneas
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const p = pendingOverflow;
                  commitModification(
                    p.searchText,
                    p.replaceText,
                    p.scope,
                    p.targets,
                    "shrink"
                  );
                  setSelectedWord(null);
                }}
              >
                Achicar automáticamente
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
