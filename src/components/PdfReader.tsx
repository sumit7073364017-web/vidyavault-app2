import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  Minimize2,
  Moon,
  RotateCw,
  Sun,
  ZoomIn,
  ZoomOut,
  Lock,
  AlertTriangle,
} from 'lucide-react';
import { formatBytes } from '../utils/format.ts';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfReaderProps {
  src: string;
  fileSize: number;
  fileName: string;
  downloadHref?: string;
  initialPage?: number;
  onPageChange?: (page: number, totalPages: number) => void;
}

export const PdfReader: React.FC<PdfReaderProps> = ({
  src,
  fileSize,
  fileName,
  downloadHref,
  initialPage = 1,
  onPageChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const initialPageRef = useRef(initialPage);

  const [numPages, setNumPages] = useState(0);
  const [pageNumber, setPageNumber] = useState(Math.max(1, initialPage));
  const [pageInput, setPageInput] = useState(String(Math.max(1, initialPage)));
  const [zoomMode, setZoomMode] = useState<'fit' | 'custom'>('fit');
  const [customScale, setCustomScale] = useState(1);
  const [effectiveScale, setEffectiveScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [nightMode, setNightMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);

  const [loadingDoc, setLoadingDoc] = useState(true);
  const [loadPct, setLoadPct] = useState(0);
  const [renderingPage, setRenderingPage] = useState(false);
  const [docError, setDocError] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [pdfPassword, setPdfPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');

  // Observe available stage width for auto Fit-Width scaling
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateWidth = () => {
      const nextWidth = Math.max(240, el.clientWidth - 24);
      setContainerWidth(nextWidth);
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Load PDF document (supports Range streaming via Service Worker or blob URL)
  const loadDocument = useCallback(
    async (password?: string) => {
      if (!src) return;

      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        renderTaskRef.current = null;
      }

      if (loadingTaskRef.current) {
        try {
          await loadingTaskRef.current.destroy();
        } catch {
          // ignore
        }
        loadingTaskRef.current = null;
      }
      pdfDocRef.current = null;

      setLoadingDoc(true);
      setDocError('');
      setPasswordError('');
      setLoadPct(0);

      const isBlob = src.startsWith('blob:');
      const loadingTask = pdfjsLib.getDocument(
        isBlob
          ? {
              url: src,
              password,
            }
          : {
              url: src,
              rangeChunkSize: 524288,
              disableAutoFetch: true,
              disableStream: true,
              password,
            },
      );
      loadingTaskRef.current = loadingTask;

      loadingTask.onProgress = (progress: { loaded: number; total: number }) => {
        if (progress.total > 0) {
          setLoadPct(Math.min(100, Math.round((progress.loaded / progress.total) * 100)));
        } else if (fileSize > 0 && progress.loaded > 0) {
          setLoadPct(Math.min(99, Math.round((progress.loaded / fileSize) * 100)));
        }
      };

      try {
        const doc = await loadingTask.promise;
        pdfDocRef.current = doc;
        const total = doc.numPages || 1;
        const safeInitial = Math.min(Math.max(1, initialPageRef.current), total);
        setNumPages(total);
        setPageNumber(safeInitial);
        setPageInput(String(safeInitial));
        setNeedsPassword(false);
        setLoadingDoc(false);
      } catch (err: unknown) {
        const anyErr = err as { name?: string; code?: number; message?: string };
        if (anyErr?.name === 'PasswordException') {
          setLoadingDoc(false);
          setNeedsPassword(true);
          if (anyErr.code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD) {
            setPasswordError('गलत पासवर्ड, कृपया सही PDF पासवर्ड डालें।');
          }
          return;
        }
        setLoadingDoc(false);
        setDocError(
          anyErr?.message ||
            'PDF लोड नहीं हो सका। आप नीचे दिए बटन से इसे सीधे डाउनलोड कर सकते हैं।',
        );
      }
    },
    [src, fileSize],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!cancelled) {
        await loadDocument();
      }
    })();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
      if (loadingTaskRef.current) {
        loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      pdfDocRef.current = null;
    };
  }, [loadDocument]);

  // Render active page onto high-DPI canvas
  useEffect(() => {
    const doc = pdfDocRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas || loadingDoc || numPages === 0 || containerWidth === 0) return;

    let cancelled = false;
    setRenderingPage(true);

    (async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }

        const page = await doc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1, rotation });
        const fitScale = Math.max(0.35, Math.min(3, containerWidth / baseViewport.width));
        const targetScale = zoomMode === 'fit' ? fitScale : customScale;
        setEffectiveScale(targetScale);

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const viewport = page.getViewport({ scale: targetScale * dpr, rotation });
        const cssViewport = page.getViewport({ scale: targetScale, rotation });

        const context = canvas.getContext('2d');
        if (!context) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        const renderTask = page.render({
          canvasContext: context,
          canvas,
          viewport,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;

        if (!cancelled) {
          setRenderingPage(false);
          if (onPageChangeRef.current) {
            onPageChangeRef.current(pageNumber, numPages);
          }
        }
      } catch (err: unknown) {
        const anyErr = err as { name?: string };
        if (anyErr?.name !== 'RenderingCancelledException' && !cancelled) {
          setRenderingPage(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, [pageNumber, numPages, loadingDoc, zoomMode, customScale, rotation, containerWidth]);

  const goToPage = useCallback(
    (next: number) => {
      if (numPages <= 0) return;
      const clamped = Math.min(Math.max(1, next), numPages);
      setPageNumber(clamped);
      setPageInput(String(clamped));
      if (stageRef.current) {
        stageRef.current.scrollTop = 0;
      }
    },
    [numPages],
  );

  // Keyboard shortcuts (Left/Right arrow for page flip)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        goToPage(pageNumber + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goToPage(pageNumber - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goToPage, pageNumber]);

  const handlePageInputSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(pageInput, 10);
    if (!Number.isNaN(parsed)) {
      goToPage(parsed);
    } else {
      setPageInput(String(pageNumber));
    }
  };

  const handleZoomIn = () => {
    const base = zoomMode === 'fit' ? effectiveScale : customScale;
    const next = Math.min(3, Math.round((base + 0.25) * 100) / 100);
    setZoomMode('custom');
    setCustomScale(next);
  };

  const handleZoomOut = () => {
    const base = zoomMode === 'fit' ? effectiveScale : customScale;
    const next = Math.max(0.4, Math.round((base - 0.25) * 100) / 100);
    setZoomMode('custom');
    setCustomScale(next);
  };

  const handleFitWidth = () => {
    setZoomMode('fit');
  };

  const handleRotate = () => {
    setRotation((prev) => (prev + 90) % 360);
  };

  const handleToggleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fallback ignored if fullscreen blocked by browser/webview
    }
  };

  const handlePasswordSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pdfPassword.trim()) return;
    loadDocument(pdfPassword);
  };

  return (
    <div
      ref={containerRef}
      className={`flex flex-col flex-1 min-h-[500px] ${
        nightMode ? 'bg-slate-950 text-slate-100' : 'bg-slate-200 text-slate-900'
      }`}
    >
      {/* Reader Control Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b ${
          nightMode
            ? 'bg-slate-900 border-slate-800 text-slate-100'
            : 'bg-white border-slate-200 text-slate-800'
        }`}
      >
        {/* Page Navigation */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => goToPage(pageNumber - 1)}
            disabled={loadingDoc || pageNumber <= 1}
            aria-label="पिछला पेज"
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <form onSubmit={handlePageInputSubmit} className="flex items-center gap-1.5">
            <input
              type="text"
              inputMode="numeric"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onBlur={handlePageInputSubmit}
              disabled={loadingDoc || numPages === 0}
              aria-label="पेज नंबर"
              className={`w-12 h-[38px] text-center text-xs font-mono tabular-nums rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                nightMode
                  ? 'bg-slate-800 border-slate-700 text-slate-100'
                  : 'bg-slate-50 border-slate-300 text-slate-900'
              }`}
            />
            <span className="text-xs font-mono tabular-nums opacity-75 whitespace-nowrap">
              / {numPages || '—'}
            </span>
          </form>

          <button
            type="button"
            onClick={() => goToPage(pageNumber + 1)}
            disabled={loadingDoc || pageNumber >= numPages}
            aria-label="अगला पेज"
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Zoom & View Controls */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={loadingDoc}
            aria-label="ज़ूम कम करें"
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleFitWidth}
            disabled={loadingDoc}
            className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-mono tabular-nums transition-colors whitespace-nowrap shrink-0 ${
              zoomMode === 'fit'
                ? 'border-blue-600 bg-blue-50 text-blue-700 font-semibold'
                : nightMode
                  ? 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {zoomMode === 'fit' ? 'फ़िट' : `${Math.round(effectiveScale * 100)}%`}
          </button>

          <button
            type="button"
            onClick={handleZoomIn}
            disabled={loadingDoc}
            aria-label="ज़ूम बढ़ाएं"
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleRotate}
            disabled={loadingDoc}
            aria-label="पेज घुमाएं"
            title="90° घुमाएं"
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors disabled:opacity-40 ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            <RotateCw className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setNightMode((prev) => !prev)}
            aria-label="नाइट रीडिंग मोड"
            title={nightMode ? 'सामान्य मोड' : 'नाइट रीडिंग मोड'}
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors ${
              nightMode
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            {nightMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={handleToggleFullscreen}
            aria-label="फुलस्क्रीन"
            title={isFullscreen ? 'फुलस्क्रीन बंद करें' : 'फुलस्क्रीन में पढ़ें'}
            className={`min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border transition-colors ${
              nightMode
                ? 'border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
            }`}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* PDF Canvas Viewport */}
      <div
        ref={stageRef}
        className={`relative flex-1 overflow-auto p-3 flex items-start justify-center min-h-[420px] ${
          isFullscreen ? 'max-h-none' : 'max-h-[65vh]'
        }`}
      >
        {loadingDoc && (
          <div className="my-auto flex flex-col items-center justify-center gap-3 p-6 text-center max-w-sm">
            <div className="w-full h-2 rounded-full bg-slate-300/60 overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-200"
                style={{ width: `${Math.max(12, loadPct)}%` }}
              />
            </div>
            <p className="text-sm font-medium">
              PDF लोड हो रही है{loadPct > 0 ? ` (${loadPct}%)` : '...'}
            </p>
            <p className="text-xs opacity-70 font-mono tabular-nums">
              आकार: {formatBytes(fileSize)}
            </p>
          </div>
        )}

        {!loadingDoc && needsPassword && (
          <form
            onSubmit={handlePasswordSubmit}
            className={`my-auto w-full max-w-sm p-5 rounded-xl border space-y-3 ${
              nightMode ? 'bg-slate-900 border-slate-700' : 'bg-white border-slate-200'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-bold">
              <Lock className="w-4 h-4 text-blue-600" />
              <span>यह PDF पासवर्ड से सुरक्षित है</span>
            </div>
            <input
              type="password"
              value={pdfPassword}
              onChange={(e) => setPdfPassword(e.target.value)}
              placeholder="PDF पासवर्ड दर्ज करें"
              className={`w-full px-3 py-2 rounded-lg border text-sm focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                nightMode
                  ? 'bg-slate-800 border-slate-700 text-white'
                  : 'bg-white border-slate-300 text-slate-900'
              }`}
            />
            {passwordError && <p className="text-xs text-red-500">{passwordError}</p>}
            <button
              type="submit"
              className="w-full py-2 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
            >
              PDF अनलॉक करें
            </button>
          </form>
        )}

        {!loadingDoc && docError && (
          <div className="my-auto flex flex-col items-center justify-center p-6 text-center space-y-3 max-w-md">
            <AlertTriangle className="w-9 h-9 text-amber-500" />
            <p className="text-sm font-medium">{docError}</p>
            {downloadHref && (
              <a
                href={downloadHref}
                download={fileName}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
              >
                <Download className="w-4 h-4" />
                PDF डाउनलोड करें
              </a>
            )}
          </div>
        )}

        {!loadingDoc && !docError && !needsPassword && (
          <div className="relative inline-block shadow-md rounded-sm overflow-hidden bg-white">
            <canvas
              ref={canvasRef}
              className="block"
              style={
                nightMode
                  ? { filter: 'invert(0.92) hue-rotate(180deg)' }
                  : undefined
              }
            />
            {renderingPage && (
              <div className="absolute top-2 right-2 px-2.5 py-1 rounded bg-slate-900/80 text-white text-[11px] font-medium">
                पेज खुल रहा है...
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Quick Page Scrubber */}
      {!loadingDoc && !docError && !needsPassword && numPages > 1 && (
        <div
          className={`flex items-center gap-3 px-4 py-2 border-t ${
            nightMode
              ? 'bg-slate-900 border-slate-800 text-slate-300'
              : 'bg-white border-slate-200 text-slate-600'
          }`}
        >
          <span className="text-[11px] font-mono tabular-nums whitespace-nowrap">पेज {pageNumber}</span>
          <input
            type="range"
            min={1}
            max={numPages}
            value={pageNumber}
            onChange={(e) => goToPage(Number(e.target.value))}
            aria-label="पेज स्लाइडर"
            className="flex-1 accent-blue-700 cursor-pointer"
          />
          <span className="text-[11px] font-mono tabular-nums whitespace-nowrap">{numPages}</span>
        </div>
      )}
    </div>
  );
};
