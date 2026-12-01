import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Download,
  CheckCircle2,
  Circle,
  Star,
  ChevronRight,
  FileText,
  Play,
  Save,
  AlertTriangle,
} from 'lucide-react';
import { api } from '../api/client.ts';
import { downloadFileToBlobUrl } from '../services/telegramClient.ts';
import type { FileItem } from '../types.ts';
import { formatBytes, formatDuration } from '../utils/format.ts';
import { PdfReader } from './PdfReader.tsx';

interface PlayerModalProps {
  file: FileItem | null;
  relatedFiles: FileItem[];
  onClose: () => void;
  onSelectFile: (item: FileItem) => void;
  onFileUpdated: (updated: FileItem) => void;
}

const SPEED_OPTIONS = [1, 1.25, 1.5, 1.75, 2];

export const PlayerModal: React.FC<PlayerModalProps> = ({
  file,
  relatedFiles,
  onClose,
  onSelectFile,
  onFileUpdated,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mediaSrc, setMediaSrc] = useState<string>('');
  const [downloadHref, setDownloadHref] = useState<string>('');
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [loadProgressPct, setLoadProgressPct] = useState(0);
  const [mediaError, setMediaError] = useState('');
  const [playbackRate, setPlaybackRate] = useState(1);
  const [notes, setNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSavedMsg, setNotesSavedMsg] = useState('');
  const [allowLargePdfPreview, setAllowLargePdfPreview] = useState(false);
  const lastSavedSecRef = useRef<number>(0);

  useEffect(() => {
    if (!file) {
      setMediaSrc('');
      setDownloadHref('');
      return;
    }
    setNotes(file.notes || '');
    setNotesSavedMsg('');
    setAllowLargePdfPreview(false);
    setLoadProgressPct(0);
    lastSavedSecRef.current = file.watched_sec || 0;

    let cancelled = false;
    let blobUrlToRevoke = '';
    setLoadingMedia(true);
    setMediaError('');

    (async () => {
      try {
        if (file.telegram_file_id || api.isBotMode()) {
          const directUrl = await api.getBotMediaUrl(file);
          if (!cancelled) {
            setMediaSrc(directUrl);
            setDownloadHref(directUrl);
            setLoadingMedia(false);
          }
          return;
        }

        await api.getMediaTicket(file.id);
        const hasSwController =
          typeof navigator !== 'undefined' &&
          'serviceWorker' in navigator &&
          Boolean(navigator.serviceWorker.controller);

        if (hasSwController) {
          if (!cancelled) {
            setMediaSrc(`/tg-media/${file.id}`);
            setDownloadHref(`/tg-media/${file.id}?download=1`);
            setLoadingMedia(false);
          }
          return;
        }

        // Fallback when Service Worker hasn't claimed first load yet (safe for <= 120 MB)
        if (file.size_bytes <= 120 * 1024 * 1024) {
          const url = await downloadFileToBlobUrl(file, (loaded, total) => {
            if (!cancelled && total > 0) {
              setLoadProgressPct(Math.round((loaded / total) * 100));
            }
          });
          if (cancelled) {
            URL.revokeObjectURL(url);
            return;
          }
          blobUrlToRevoke = url;
          setMediaSrc(url);
          setDownloadHref(url);
          setLoadingMedia(false);
        } else {
          throw new Error(
            '2 GB तक बड़ी फाइलें बिना क्रैश हुए स्ट्रीम करने के लिए कृपया पेज को एक बार रीफ़्रेश करें ताकि ब्राउज़र स्ट्रीमिंग इंजन सक्रिय हो सके।',
          );
        }
      } catch (err) {
        if (!cancelled) {
          setMediaError(err instanceof Error ? err.message : 'मीडिया लोड नहीं हो सका।');
          setLoadingMedia(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (blobUrlToRevoke) {
        URL.revokeObjectURL(blobUrlToRevoke);
      }
    };
  }, [file]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, mediaSrc]);

  if (!file) return null;

  const isVideo = file.file_type === 'video';
  const isAudio = file.file_type === 'audio';
  const isPdf = file.file_type === 'pdf';
  const isLargePdf = isPdf && file.size_bytes > 150 * 1024 * 1024;

  const handleVideoLoadedMetadata = () => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
      if (file.watched_sec > 5 && file.watched_sec < (videoRef.current.duration || Infinity) - 10) {
        videoRef.current.currentTime = file.watched_sec;
      }
    }
  };

  const persistProgress = async (currentSec: number, forceCompleted?: boolean) => {
    const rounded = Math.floor(currentSec);
    if (!forceCompleted && Math.abs(rounded - lastSavedSecRef.current) < 10) return;
    lastSavedSecRef.current = rounded;
    try {
      const updated = await api.updateFile(file.id, {
        watchedSec: rounded,
        ...(forceCompleted ? { isCompleted: true } : {}),
      });
      onFileUpdated(updated);
    } catch {
      // ignore background sync error
    }
  };

  const persistPdfPage = async (page: number, totalPages: number) => {
    if (page === lastSavedSecRef.current && !(totalPages > 0 && page >= totalPages && file.is_completed !== 1)) {
      return;
    }
    lastSavedSecRef.current = page;
    try {
      const updated = await api.updateFile(file.id, {
        watchedSec: page,
        ...(totalPages > 0 && page >= totalPages ? { isCompleted: true } : {}),
      });
      onFileUpdated(updated);
    } catch {
      // ignore background sync error
    }
  };

  const handleToggleCompleted = async () => {
    const updated = await api.updateFile(file.id, {
      isCompleted: file.is_completed !== 1,
    });
    onFileUpdated(updated);
  };

  const handleToggleStar = async () => {
    const updated = await api.updateFile(file.id, {
      isStarred: file.is_starred !== 1,
    });
    onFileUpdated(updated);
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    setNotesSavedMsg('');
    try {
      const updated = await api.updateFile(file.id, { notes });
      onFileUpdated(updated);
      setNotesSavedMsg('नोट्स सेव हो गए');
    } finally {
      setSavingNotes(false);
    }
  };

  const otherLectures = relatedFiles.filter((r) => r.id !== file.id).slice(0, 20);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
      <div className="w-full max-w-6xl bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[94vh]">
        {/* Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-slate-200 bg-white">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 truncate">{file.title}</h2>
            <div className="flex items-center gap-2 text-xs text-slate-500 font-mono">
              <span>{formatBytes(file.size_bytes)}</span>
              {file.duration_sec > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{formatDuration(file.duration_sec)}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="truncate font-sans">{file.original_name}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleToggleCompleted}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                file.is_completed === 1
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {file.is_completed === 1 ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
              ) : (
                <Circle className="w-3.5 h-3.5 text-slate-400" />
              )}
              {file.is_completed === 1 ? (isPdf ? 'पढ़ा गया' : 'देखा गया') : 'पूर्ण चिह्नित करें'}
            </button>

            <button
              type="button"
              onClick={handleToggleStar}
              aria-label="पसंदीदा"
              className={`p-2 rounded-lg border transition-colors ${
                file.is_starred === 1
                  ? 'border-amber-300 bg-amber-50 text-amber-600'
                  : 'border-slate-300 text-slate-500 hover:bg-slate-50'
              }`}
            >
              <Star className={`w-4 h-4 ${file.is_starred === 1 ? 'fill-amber-500' : ''}`} />
            </button>

            {downloadHref && (
              <a
                href={downloadHref}
                download={file.original_name}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                डाउनलोड
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="बंद करें"
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Main Split Layout */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-3 bg-slate-50">
          {/* Left / Main Viewport */}
          <div className="lg:col-span-2 flex flex-col bg-slate-950">
            {loadingMedia && (
              <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center text-slate-300 text-sm gap-2 p-6">
                <span>
                  सीधे Telegram से स्ट्रीम तैयार की जा रही है
                  {loadProgressPct > 0 ? ` (${loadProgressPct}%)` : '...'}
                </span>
              </div>
            )}

            {mediaError && (
              <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center p-6 text-center text-red-300 text-sm gap-3">
                <p className="max-w-md">{mediaError}</p>
              </div>
            )}

            {!loadingMedia && !mediaError && mediaSrc && isVideo && (
              <div className="flex flex-col flex-1">
                <video
                  ref={videoRef}
                  key={mediaSrc}
                  src={mediaSrc}
                  controls
                  autoPlay
                  playsInline
                  onLoadedMetadata={handleVideoLoadedMetadata}
                  onTimeUpdate={(e) => persistProgress(e.currentTarget.currentTime)}
                  onEnded={(e) => persistProgress(e.currentTarget.duration || 0, true)}
                  className="w-full max-h-[65vh] bg-black flex-1"
                />
                <div className="flex items-center justify-between gap-4 px-4 py-2.5 bg-slate-900 border-t border-slate-800 text-slate-200">
                  <span className="text-xs text-slate-400">प्लेबैक गति (Speed):</span>
                  <div className="flex items-center gap-1">
                    {SPEED_OPTIONS.map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        onClick={() => setPlaybackRate(spd)}
                        className={`px-2.5 py-1 rounded text-xs font-mono transition-colors whitespace-nowrap ${
                          playbackRate === spd
                            ? 'bg-blue-600 text-white font-semibold'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {!loadingMedia && !mediaError && mediaSrc && isAudio && (
              <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center p-8 bg-slate-900 text-white gap-4">
                <p className="text-sm font-medium text-slate-200">{file.title}</p>
                <audio src={mediaSrc} controls autoPlay className="w-full max-w-md" />
              </div>
            )}

            {!loadingMedia && !mediaError && mediaSrc && isPdf && (
              <div className="flex-1 min-h-[500px] bg-slate-100 flex flex-col">
                {isLargePdf && !allowLargePdfPreview ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4">
                    <AlertTriangle className="w-10 h-10 text-amber-600" />
                    <div className="max-w-md space-y-1.5">
                      <h3 className="text-base font-bold text-slate-900">
                        यह बहुत बड़ी PDF फाइल है ({formatBytes(file.size_bytes)})
                      </h3>
                      <p className="text-sm text-slate-600">
                        आप चाहें तो इसे सीधे डाउनलोड कर सकते हैं या यहीं पेज-बाय-पेज स्ट्रीम करके पढ़ सकते हैं।
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setAllowLargePdfPreview(true)}
                        className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                      >
                        यहीं PDF रीडर में खोलें
                      </button>
                      <a
                        href={downloadHref}
                        download={file.original_name}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-sm font-semibold whitespace-nowrap"
                      >
                        <Download className="w-4 h-4" />
                        PDF डाउनलोड करें
                      </a>
                    </div>
                  </div>
                ) : (
                  <PdfReader
                    key={file.id}
                    src={mediaSrc}
                    fileSize={file.size_bytes}
                    fileName={file.original_name}
                    downloadHref={downloadHref}
                    initialPage={file.watched_sec > 1 ? file.watched_sec : 1}
                    onPageChange={persistPdfPage}
                  />
                )}
              </div>
            )}

            {!loadingMedia && !mediaError && mediaSrc && !isVideo && !isAudio && !isPdf && (
              <div className="flex-1 min-h-[340px] flex flex-col items-center justify-center p-8 bg-slate-100 text-center space-y-4">
                <FileText className="w-12 h-12 text-slate-400" />
                <div>
                  <p className="text-base font-semibold text-slate-900">{file.original_name}</p>
                  <p className="text-sm text-slate-600 mt-1">
                    आकार: {formatBytes(file.size_bytes)} — यह दस्तावेज़ सीधे डाउनलोड के लिए तैयार है।
                  </p>
                </div>
                <a
                  href={downloadHref}
                  download={file.original_name}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  फाइल डाउनलोड करें
                </a>
              </div>
            )}
          </div>

          {/* Right Sidebar: Study Notes & Chapter Playlist */}
          <div className="bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col max-h-[65vh] lg:max-h-full overflow-y-auto">
            <div className="p-4 border-b border-slate-200 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">मेरे स्टडी नोट्स</h3>
                {notesSavedMsg && <span className="text-xs text-emerald-700">{notesSavedMsg}</span>}
              </div>
              <textarea
                rows={4}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="इस लेक्चर या PDF के मुख्य बिंदु यहाँ लिखें..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="button"
                onClick={handleSaveNotes}
                disabled={savingNotes}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium disabled:opacity-60 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                {savingNotes ? 'सेव हो रहा है...' : 'नोट्स सेव करें'}
              </button>
            </div>

            <div className="p-4 space-y-2.5 flex-1">
              <h3 className="text-sm font-bold text-slate-900">
                इसी अध्याय की अन्य फाइलें ({otherLectures.length})
              </h3>
              {otherLectures.length === 0 ? (
                <p className="text-xs text-slate-500">इस फोल्डर में अभी कोई अन्य वीडियो या PDF नहीं है।</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {otherLectures.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectFile(item)}
                      className="w-full flex items-center justify-between gap-2.5 px-3 py-2.5 text-left hover:bg-slate-50 transition-colors"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {item.file_type === 'video' ? (
                          <Play className="w-4 h-4 text-blue-700 shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-amber-700 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-900 truncate">{item.title}</p>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {item.file_type === 'pdf' ? 'PDF' : item.file_type === 'video' ? 'वीडियो' : 'फाइल'} ·{' '}
                            {formatBytes(item.size_bytes)}
                          </p>
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
