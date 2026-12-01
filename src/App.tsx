import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Edit3,
  FileText,
  Folder as FolderIcon,
  FolderInput,
  FolderPlus,
  FolderSync,
  HardDrive,
  Home,
  LayoutGrid,
  List,
  Lock,
  Menu,
  Music,
  Play,
  Plus,
  Search,
  Settings,
  Star,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import { api, setAuthToken, setUnauthorizedHandler } from './api/client.ts';
import { AuthGate } from './components/AuthGate.tsx';
import { BatchModal } from './components/BatchModal.tsx';
import { MoveFilesModal } from './components/MoveFilesModal.tsx';
import { PlayerModal } from './components/PlayerModal.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { TelegramSetupModal } from './components/TelegramSetupModal.tsx';
import { UploadDrawer } from './components/UploadDrawer.tsx';
import type { Batch, FileItem, Folder, TelegramStatus, UploadTask, VaultStats } from './types.ts';
import { BATCH_COVER_IMAGES, extractVideoDuration, formatBytes, formatDateHi, formatDuration } from './utils/format.ts';

type ViewScope =
  | { mode: 'batches' }
  | { mode: 'all' }
  | { mode: 'starred' }
  | { mode: 'general' }
  | { mode: 'batch'; batchId: number };

const CHUNK_SIZE = 512 * 1024; // 512 KB exact Telegram SaveBigFilePart chunk size

function randomTelegramFileId(): string {
  const high = Math.floor(1 + Math.random() * 8999999);
  const low = Math.floor(100000000 + Math.random() * 899999999);
  return `${high}${low}`;
}

export default function App() {
  // Auth state
  const [authChecking, setAuthChecking] = useState(true);
  const [authConfigured, setAuthConfigured] = useState(false);
  const [envLocked, setEnvLocked] = useState(false);
  const [unlocked, setUnlocked] = useState(false);

  // Core data state
  const [stats, setStats] = useState<VaultStats>({
    totalFiles: 0,
    totalBytes: 0,
    videoCount: 0,
    pdfCount: 0,
    completedVideos: 0,
    batchCount: 0,
  });
  const [batches, setBatches] = useState<Batch[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [filesTotal, setFilesTotal] = useState(0);
  const [filesTotalPages, setFilesTotalPages] = useState(1);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Navigation & filter state
  const [scope, setScope] = useState<ViewScope>({ mode: 'batches' });
  const [currentFolderId, setCurrentFolderId] = useState<number | null>(null);
  const [typeFilter, setTypeFilter] = useState<'all' | 'video' | 'pdf' | 'document'>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'name' | 'size_desc'>('newest');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [viewLayout, setViewLayout] = useState<'grid' | 'table'>('grid');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Telegram status & modals
  const [tgStatus, setTgStatus] = useState<TelegramStatus>({
    connected: false,
    configured: false,
    user: null,
    targetChatId: 'me',
    targetChatTitle: 'Saved Messages',
  });
  const [tgModalOpen, setTgModalOpen] = useState(false);
  const [tgModalTab, setTgModalTab] = useState<'connect' | 'sync'>('connect');
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [editingBatch, setEditingBatch] = useState<Batch | null>(null);
  const [activePlayerFile, setActivePlayerFile] = useState<FileItem | null>(null);

  // Folder create/rename inline modal
  const [folderDialog, setFolderDialog] = useState<{
    open: boolean;
    mode: 'create' | 'rename';
    folder?: Folder;
    name: string;
  }>({ open: false, mode: 'create', name: '' });

  // File rename modal
  const [renameFileDialog, setRenameFileDialog] = useState<{
    file: FileItem | null;
    title: string;
  }>({ file: null, title: '' });

  // Delete confirmation modal (no window.confirm)
  const [deleteConfirm, setDeleteConfirm] = useState<{
    kind: 'file' | 'bulk-files' | 'folder' | 'batch';
    id?: number;
    ids?: number[];
    label: string;
    alsoDeleteTelegram: boolean;
  } | null>(null);

  // Multi-select & bulk move
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [moveFileIds, setMoveFileIds] = useState<number[]>([]);

  // Cover image fallback tracking
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  // Banner feedback
  const [notice, setNotice] = useState<string>('');

  // Chunked 2GB Upload Queue
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTasks, setUploadTasks] = useState<UploadTask[]>([]);
  const uploadControlRef = useRef<Map<string, { paused: boolean; cancelled: boolean; abort?: AbortController }>>(
    new Map(),
  );
  const activeUploadRunningRef = useRef(false);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUnlocked(false);
    });
    api
      .getAuthStatus()
      .then((res) => {
        setAuthConfigured(res.configured);
        setEnvLocked(res.envLocked);
      })
      .finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const refreshStatsAndBatches = useCallback(async () => {
    const [st, bList] = await Promise.all([api.getStats(), api.listBatches()]);
    setStats(st);
    setBatches(bList);
  }, []);

  const refreshTelegram = useCallback(async () => {
    const status = await api.getTelegramStatus();
    setTgStatus(status);
  }, []);

  const refreshFolders = useCallback(async () => {
    if (scope.mode === 'batch') {
      const f = await api.listFolders(scope.batchId);
      setFolders(f);
    } else if (scope.mode === 'general') {
      const f = await api.listFolders('general');
      setFolders(f);
    } else {
      const f = await api.listFolders(null);
      setFolders(f);
    }
  }, [scope]);

  const refreshFiles = useCallback(async () => {
    if (scope.mode === 'batches' && !debouncedSearch) {
      setFiles([]);
      setFilesTotal(0);
      setFilesTotalPages(1);
      return;
    }
    setLoadingFiles(true);
    try {
      const res = await api.listFiles({
        batchId:
          scope.mode === 'batch'
            ? scope.batchId
            : scope.mode === 'general'
              ? 'general'
              : undefined,
        folderId:
          scope.mode === 'batch' || scope.mode === 'general'
            ? currentFolderId !== null
              ? currentFolderId
              : 'root'
            : 'all',
        type: typeFilter === 'all' ? undefined : typeFilter,
        starred: scope.mode === 'starred',
        search: debouncedSearch || undefined,
        sort: sortBy,
        page,
        limit: 40,
      });
      setFiles(res.items);
      setFilesTotal(res.total);
      setFilesTotalPages(res.totalPages);
      setSelectedIds([]);
    } finally {
      setLoadingFiles(false);
    }
  }, [scope, currentFolderId, typeFilter, sortBy, debouncedSearch, page]);

  useEffect(() => {
    if (!unlocked) return;
    refreshStatsAndBatches();
    refreshTelegram();
  }, [unlocked, refreshStatsAndBatches, refreshTelegram]);

  useEffect(() => {
    if (!unlocked) return;
    refreshFolders();
  }, [unlocked, refreshFolders]);

  useEffect(() => {
    if (!unlocked) return;
    refreshFiles();
  }, [unlocked, refreshFiles]);

  // Process chunked 2GB upload queue sequentially (zero crash, < 2MB RAM)
  const processNextUpload = useCallback(async () => {
    if (activeUploadRunningRef.current) return;
    const nextTask = uploadTasks.find((t) => t.status === 'queued');
    if (!nextTask) return;

    activeUploadRunningRef.current = true;
    const taskId = nextTask.id;
    const ctrl = uploadControlRef.current.get(taskId) || { paused: false, cancelled: false };
    uploadControlRef.current.set(taskId, ctrl);

    const updateTask = (patch: Partial<UploadTask>) => {
      setUploadTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, ...patch } : t)));
    };

    try {
      updateTask({ status: 'uploading', error: undefined });
      const file = nextTask.file;
      const durationSec = await extractVideoDuration(file);

      if (tgStatus.mode === 'bot' || api.isBotMode()) {
        const startedAt = Date.now();
        const abort = new AbortController();
        ctrl.abort = abort;
        updateTask({ currentPart: 1, totalParts: 1 });

        await api.uploadBotFile({
          file,
          title: nextTask.title,
          durationSec,
          targetChatId: nextTask.targetChatId,
          batchId: nextTask.batchId,
          folderId: nextTask.folderId,
          signal: abort.signal,
          onProgress: (loaded, total) => {
            const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
            updateTask({
              uploadedBytes: loaded,
              totalBytes: total || file.size,
              speedBytesPerSec: Math.round(loaded / elapsedSec),
            });
          },
        });

        updateTask({ status: 'completed', uploadedBytes: file.size });
        await Promise.all([refreshStatsAndBatches(), refreshFiles()]);
        return;
      }

      const totalParts = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const isBig = file.size > 10 * 1024 * 1024;
      const tgFileId = randomTelegramFileId();

      let partIndex = 0;
      let uploadedBytes = 0;
      const startedAt = Date.now();

      while (partIndex < totalParts) {
        if (ctrl.cancelled) {
          updateTask({ status: 'cancelled' });
          activeUploadRunningRef.current = false;
          return;
        }
        while (ctrl.paused) {
          updateTask({ status: 'paused', speedBytesPerSec: 0 });
          await new Promise((r) => window.setTimeout(r, 350));
          if (ctrl.cancelled) {
            updateTask({ status: 'cancelled' });
            activeUploadRunningRef.current = false;
            return;
          }
        }
        updateTask({ status: 'uploading' });

        const offset = partIndex * CHUNK_SIZE;
        const slice = file.slice(offset, Math.min(file.size, offset + CHUNK_SIZE));
        const buffer = await slice.arrayBuffer();

        let attempt = 0;
        while (true) {
          try {
            const abort = new AbortController();
            ctrl.abort = abort;
            await api.uploadPartRaw(tgFileId, partIndex, totalParts, isBig, buffer, abort.signal);
            break;
          } catch (err) {
            if (ctrl.cancelled) throw err;
            attempt++;
            if (attempt >= 3) throw err;
            await new Promise((r) => window.setTimeout(r, 1000 * attempt));
          }
        }

        uploadedBytes += buffer.byteLength;
        partIndex++;
        const elapsedSec = Math.max(0.2, (Date.now() - startedAt) / 1000);
        updateTask({
          uploadedBytes,
          currentPart: partIndex,
          totalParts,
          speedBytesPerSec: Math.round(uploadedBytes / elapsedSec),
        });
      }

      updateTask({ status: 'committing', speedBytesPerSec: 0 });
      await api.commitUpload({
        fileId: tgFileId,
        totalParts,
        isBig,
        fileName: file.name,
        title: nextTask.title,
        mimeType: file.type || 'application/octet-stream',
        fileSize: file.size,
        durationSec,
        targetChatId: nextTask.targetChatId,
        batchId: nextTask.batchId,
        folderId: nextTask.folderId,
      });

      updateTask({ status: 'completed', uploadedBytes: file.size });
      await Promise.all([refreshStatsAndBatches(), refreshFiles()]);
    } catch (err) {
      if (!ctrl.cancelled) {
        updateTask({
          status: 'error',
          speedBytesPerSec: 0,
          error: err instanceof Error ? err.message : 'अपलोड असफल रहा।',
        });
      }
    } finally {
      activeUploadRunningRef.current = false;
    }
  }, [uploadTasks, tgStatus.mode, refreshStatsAndBatches, refreshFiles]);

  useEffect(() => {
    const hasQueued = uploadTasks.some((t) => t.status === 'queued');
    if (hasQueued && !activeUploadRunningRef.current) {
      processNextUpload();
    }
  }, [uploadTasks, processNextUpload]);

  const handleSelectUploadFiles = (selectedList: FileList | null) => {
    if (!selectedList || selectedList.length === 0) return;
    if (!tgStatus.connected) {
      setTgModalTab('connect');
      setTgModalOpen(true);
      setNotice('फाइल अपलोड करने से पहले कृपया अपना Telegram खाता जोड़ें।');
      return;
    }

    const activeBatch = scope.mode === 'batch' ? batches.find((b) => b.id === scope.batchId) : undefined;
    const targetChatId = activeBatch?.telegram_chat_id || tgStatus.targetChatId || 'me';
    const targetBatchId = scope.mode === 'batch' ? scope.batchId : null;
    const targetFolderId = scope.mode === 'batch' || scope.mode === 'general' ? currentFolderId : null;

    const botMode = tgStatus.mode === 'bot' || api.isBotMode();
    const newTasks: UploadTask[] = [];
    for (let i = 0; i < selectedList.length; i++) {
      const f = selectedList[i];
      if (f.size === 0) continue;
      if (botMode && f.size > 50 * 1024 * 1024) {
        setNotice(
          `"${f.name}" ${formatBytes(f.size)} की है — Telegram Bot API से एक बार में अधिकतम 50 MB तक की फाइल अपलोड होती है।`,
        );
        continue;
      }
      if (!botMode && f.size > 4 * 1024 * 1024 * 1024) {
        setNotice(`"${f.name}" 4 GB से बड़ी है — Telegram अधिकतम 2 GB (या Premium पर 4 GB) तक सपोर्ट करता है।`);
        continue;
      }
      newTasks.push({
        id: `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
        file: f,
        title: f.name.replace(/\.[^.]+$/, ''),
        batchId: targetBatchId,
        folderId: targetFolderId,
        targetChatId,
        status: 'queued',
        uploadedBytes: 0,
        totalBytes: f.size,
        currentPart: 0,
        totalParts: botMode ? 1 : Math.max(1, Math.ceil(f.size / CHUNK_SIZE)),
        speedBytesPerSec: 0,
      });
    }

    if (newTasks.length > 0) {
      setUploadTasks((prev) => [...prev, ...newTasks]);
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handlePauseTask = (id: string) => {
    const ctrl = uploadControlRef.current.get(id);
    if (ctrl) ctrl.paused = true;
  };

  const handleResumeTask = (id: string) => {
    const ctrl = uploadControlRef.current.get(id);
    if (ctrl) ctrl.paused = false;
  };

  const handleCancelTask = (id: string) => {
    const ctrl = uploadControlRef.current.get(id);
    if (ctrl) {
      ctrl.cancelled = true;
      ctrl.abort?.abort();
    }
    setUploadTasks((prev) => prev.filter((t) => t.id !== id));
  };

  const activeBatch = useMemo(
    () => (scope.mode === 'batch' ? batches.find((b) => b.id === scope.batchId) || null : null),
    [scope, batches],
  );

  // Folder breadcrumbs inside current batch or general drive
  const folderBreadcrumbs = useMemo(() => {
    const chain: Folder[] = [];
    let ptr = currentFolderId;
    const map = new Map(folders.map((f) => [f.id, f]));
    let guard = 0;
    while (ptr !== null && guard < 20) {
      const f = map.get(ptr);
      if (!f) break;
      chain.unshift(f);
      ptr = f.parent_id;
      guard++;
    }
    return chain;
  }, [folders, currentFolderId]);

  const childFolders = useMemo(() => {
    if (scope.mode !== 'batch' && scope.mode !== 'general') return [];
    return folders.filter((f) => f.parent_id === currentFolderId);
  }, [folders, scope, currentFolderId]);

  const openScope = (next: ViewScope, folderId: number | null = null) => {
    setScope(next);
    setCurrentFolderId(folderId);
    setPage(1);
    setSelectedIds([]);
    setMobileMenuOpen(false);
  };

  const handleSaveFolderDialog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderDialog.name.trim()) return;
    if (folderDialog.mode === 'create') {
      await api.createFolder({
        name: folderDialog.name.trim(),
        batchId: scope.mode === 'batch' ? scope.batchId : null,
        parentId: currentFolderId,
      });
    } else if (folderDialog.folder) {
      await api.updateFolder(folderDialog.folder.id, { name: folderDialog.name.trim() });
    }
    setFolderDialog({ open: false, mode: 'create', name: '' });
    await refreshFolders();
  };

  const handleSaveRenameFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameFileDialog.file || !renameFileDialog.title.trim()) return;
    const updated = await api.updateFile(renameFileDialog.file.id, {
      title: renameFileDialog.title.trim(),
    });
    setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
    setRenameFileDialog({ file: null, title: '' });
  };

  const handleExecuteDelete = async () => {
    if (!deleteConfirm) return;
    if (deleteConfirm.kind === 'file' && deleteConfirm.id) {
      await api.deleteFile(deleteConfirm.id, deleteConfirm.alsoDeleteTelegram);
      await Promise.all([refreshFiles(), refreshStatsAndBatches()]);
    } else if (deleteConfirm.kind === 'bulk-files' && deleteConfirm.ids) {
      await api.bulkDeleteFiles(deleteConfirm.ids, deleteConfirm.alsoDeleteTelegram);
      setSelectedIds([]);
      await Promise.all([refreshFiles(), refreshStatsAndBatches()]);
    } else if (deleteConfirm.kind === 'folder' && deleteConfirm.id) {
      if (currentFolderId === deleteConfirm.id) setCurrentFolderId(null);
      await api.deleteFolder(deleteConfirm.id);
      await Promise.all([refreshFolders(), refreshFiles()]);
    } else if (deleteConfirm.kind === 'batch' && deleteConfirm.id) {
      await api.deleteBatch(deleteConfirm.id);
      if (scope.mode === 'batch' && scope.batchId === deleteConfirm.id) {
        openScope({ mode: 'batches' });
      }
      await refreshStatsAndBatches();
    }
    setDeleteConfirm(null);
  };

  const toggleSelectFile = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleToggleStarQuick = async (item: FileItem) => {
    const updated = await api.updateFile(item.id, { isStarred: item.is_starred !== 1 });
    setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        पोर्टल लोड हो रहा है...
      </div>
    );
  }

  if (!unlocked) {
    return (
      <AuthGate
        configured={authConfigured}
        envLocked={envLocked}
        onUnlocked={() => setUnlocked(true)}
      />
    );
  }

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-64 shrink-0">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
        <button
          type="button"
          onClick={() => openScope({ mode: 'batches' })}
          className="text-left"
        >
          <span className="text-lg font-bold tracking-tight text-slate-900 block">VidyaVault</span>
          <span className="text-[11px] text-slate-500 block">Telegram स्टडी क्लाउड</span>
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 text-slate-500 rounded-lg hover:bg-slate-100"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Storage Overview */}
      <div className="px-5 py-4 border-b border-slate-100 space-y-2">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-medium text-slate-500">संग्रहित सामग्री</span>
          <span className="text-xs text-blue-700 font-medium">असीमित Telegram</span>
        </div>
        <p className="text-2xl font-bold text-slate-900 font-mono tabular-nums">
          {formatBytes(stats.totalBytes)}
        </p>
        <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums">
          <span>{stats.videoCount} वीडियो</span>
          <span aria-hidden="true">·</span>
          <span>{stats.pdfCount} PDF</span>
          <span aria-hidden="true">·</span>
          <span>{stats.completedVideos} पूर्ण</span>
        </div>
      </div>

      {/* Main Nav */}
      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => openScope({ mode: 'batches' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              scope.mode === 'batches'
                ? 'bg-blue-50 text-blue-800 font-semibold'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Home className="w-4 h-4 shrink-0" />
            <span className="truncate">मेरे बैच (होम)</span>
          </button>

          <button
            type="button"
            onClick={() => openScope({ mode: 'all' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              scope.mode === 'all'
                ? 'bg-blue-50 text-blue-800 font-semibold'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            <span className="truncate">सभी फाइलें ({stats.totalFiles})</span>
          </button>

          <button
            type="button"
            onClick={() => openScope({ mode: 'starred' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              scope.mode === 'starred'
                ? 'bg-blue-50 text-blue-800 font-semibold'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Star className="w-4 h-4 shrink-0" />
            <span className="truncate">ज़रूरी / पसंदीदा</span>
          </button>

          <button
            type="button"
            onClick={() => openScope({ mode: 'general' })}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
              scope.mode === 'general'
                ? 'bg-blue-50 text-blue-800 font-semibold'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <HardDrive className="w-4 h-4 shrink-0" />
            <span className="truncate">जनरल फाइल मैनेजर</span>
          </button>
        </div>

        {/* Batches List */}
        <div>
          <div className="flex items-center justify-between px-3 mb-1.5">
            <span className="text-xs font-semibold text-slate-500">कोर्स व बैच</span>
            <button
              type="button"
              onClick={() => {
                setEditingBatch(null);
                setBatchModalOpen(true);
              }}
              title="नया बैच बनाएँ"
              className="p-1 rounded text-blue-700 hover:bg-blue-50"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          <div className="space-y-0.5">
            {batches.map((b) => {
              const isCurrent = scope.mode === 'batch' && scope.batchId === b.id;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => openScope({ mode: 'batch', batchId: b.id })}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
                    isCurrent
                      ? 'bg-blue-50 text-blue-800 font-semibold'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <BookOpen className="w-4 h-4 shrink-0 text-slate-400" />
                    <span className="truncate">{b.title}</span>
                  </span>
                  <span className="text-xs text-slate-400 font-mono tabular-nums shrink-0">
                    {b.file_count || 0}
                  </span>
                </button>
              );
            })}
            {batches.length === 0 && (
              <p className="px-3 py-2 text-xs text-slate-400">अभी कोई बैच नहीं बना है।</p>
            )}
          </div>
        </div>
      </nav>

      {/* Bottom Controls */}
      <div className="p-3 border-t border-slate-200 space-y-1.5">
        <PWAInstallButton />
        <button
          type="button"
          onClick={() => {
            setTgModalTab('connect');
            setTgModalOpen(true);
            setMobileMenuOpen(false);
          }}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-sm transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0 text-slate-800 font-medium">
            <Settings className="w-4 h-4 shrink-0 text-slate-500" />
            <span className="truncate">Telegram सेटिंग्स</span>
          </span>
          <span className={`text-xs font-medium shrink-0 ${tgStatus.connected ? 'text-emerald-700' : 'text-amber-700'}`}>
            {tgStatus.connected ? 'जुड़ा है' : 'जोड़ें'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            setAuthToken(null);
            setUnlocked(false);
          }}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100 transition-colors"
        >
          <Lock className="w-4 h-4 shrink-0" />
          <span>पोर्टल लॉक करें</span>
        </button>
      </div>
    </div>
  );

  const showFilesWorkspace = scope.mode !== 'batches' || debouncedSearch.length > 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block sticky top-0 h-screen">{sidebarContent}</aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 h-full">{sidebarContent}</div>
        </div>
      )}

      {/* Hidden File Picker (Supports multi-select, up to 2GB+ videos and PDFs) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => handleSelectUploadFiles(e.target.files)}
      />

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="मेनू खोलें"
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Breadcrumbs */}
            <div className="flex items-center gap-1.5 text-sm min-w-0 overflow-hidden">
              <button
                type="button"
                onClick={() => openScope({ mode: 'batches' })}
                className="font-semibold text-slate-700 hover:text-blue-700 whitespace-nowrap shrink-0"
              >
                होम
              </button>
              {scope.mode === 'all' && (
                <>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="font-semibold text-slate-900 truncate">सभी फाइलें</span>
                </>
              )}
              {scope.mode === 'starred' && (
                <>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="font-semibold text-slate-900 truncate">पसंदीदा</span>
                </>
              )}
              {scope.mode === 'general' && (
                <>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setCurrentFolderId(null)}
                    className="font-semibold text-slate-900 hover:text-blue-700 truncate"
                  >
                    जनरल फाइल मैनेजर
                  </button>
                </>
              )}
              {activeBatch && (
                <>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setCurrentFolderId(null)}
                    className="font-semibold text-slate-900 hover:text-blue-700 truncate"
                  >
                    {activeBatch.title}
                  </button>
                </>
              )}
              {folderBreadcrumbs.map((f) => (
                <React.Fragment key={f.id}>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => setCurrentFolderId(f.id)}
                    className="font-medium text-slate-700 hover:text-blue-700 truncate max-w-[140px]"
                  >
                    {f.name}
                  </button>
                </React.Fragment>
              ))}
            </div>
          </div>

          {/* Search & Primary Actions */}
          <div className="flex items-center gap-2.5 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="वीडियो या PDF खोजें..."
                className="w-full rounded-lg border border-slate-300 bg-slate-50 focus:bg-white pl-9 pr-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setTgModalTab(tgStatus.connected ? 'sync' : 'connect');
                setTgModalOpen(true);
              }}
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <FolderSync className="w-4 h-4 text-blue-700" />
              Telegram सिंक
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              फाइल अपलोड करें
            </button>
          </div>
        </header>

        {/* Notice Toast */}
        {notice && (
          <div className="mx-4 sm:mx-6 mt-4 rounded-lg bg-blue-50 border border-blue-200 px-4 py-2.5 flex items-center justify-between gap-3 text-sm text-blue-900">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="text-blue-700 hover:text-blue-900">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Viewport Body */}
        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {/* Connection Banner if Telegram isn't connected yet */}
          {!tgStatus.connected && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-base font-bold text-slate-900">
                  अपना Telegram Bot और चैनल जोड़ें (बिना OTP)
                </h2>
                <p className="text-sm text-slate-600">
                  केवल अपना Bot Token और Channel ID डालकर सीधे अपने निजी Telegram चैनल में वीडियो और PDF सेव करें।
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTgModalTab('connect');
                  setTgModalOpen(true);
                }}
                className="px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap shrink-0"
              >
                Telegram Bot जोड़ें
              </button>
            </div>
          )}

          {/* HOME / BATCHES VIEW */}
          {!showFilesWorkspace && (
            <section className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="text-xl font-bold text-slate-900">मेरे स्टडी बैच और कोर्स</h1>
                  <p className="text-sm text-slate-600">
                    PW की तरह अपने विषय, अध्याय, लेक्चर वीडियो और PDF नोट्स व्यवस्थित रखें।
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingBatch(null);
                    setBatchModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  नया बैच बनाएँ
                </button>
              </div>

              {batches.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
                  <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center mx-auto">
                    <BookOpen className="w-6 h-6" />
                  </div>
                  <div className="max-w-md mx-auto space-y-1.5">
                    <h3 className="text-base font-bold text-slate-900">अभी कोई बैच नहीं बना है</h3>
                    <p className="text-sm text-slate-600">
                      शुरू करने के लिए अपना पहला बैच बनाएँ (जैसे Physics, UPSC या कोई भी कोर्स) — या ऊपर से सीधे फाइल अपलोड करें।
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingBatch(null);
                        setBatchModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                    >
                      <Plus className="w-4 h-4" />
                      पहला बैच बनाएँ
                    </button>
                    <button
                      type="button"
                      onClick={() => openScope({ mode: 'general' })}
                      className="px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      जनरल फाइल मैनेजर खोलें
                    </button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {batches.map((b) => {
                    const imgKey = `${b.id}_${b.cover_key}`;
                    const imgSrc = BATCH_COVER_IMAGES[b.cover_key] || BATCH_COVER_IMAGES.lecture;
                    return (
                      <div
                        key={b.id}
                        className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col hover:border-slate-300 transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => openScope({ mode: 'batch', batchId: b.id })}
                          className="aspect-video w-full bg-slate-100 relative overflow-hidden text-left"
                        >
                          {!brokenImages[imgKey] ? (
                            <img
                              src={imgSrc}
                              alt={b.title}
                              referrerPolicy="no-referrer"
                              onError={() => setBrokenImages((prev) => ({ ...prev, [imgKey]: true }))}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <div className="w-full h-full bg-gradient-to-br from-slate-800 to-blue-900 flex items-center justify-center text-white">
                              <BookOpen className="w-8 h-8 opacity-80" />
                            </div>
                          )}
                        </button>

                        <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                          <div>
                            <button
                              type="button"
                              onClick={() => openScope({ mode: 'batch', batchId: b.id })}
                              className="text-left w-full"
                            >
                              <h3 className="text-base font-bold text-slate-900 hover:text-blue-700 truncate">
                                {b.title}
                              </h3>
                            </button>
                            {b.subtitle && (
                              <p className="text-xs text-slate-600 mt-1 line-clamp-2">{b.subtitle}</p>
                            )}
                          </div>

                          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                            <div className="text-xs text-slate-500 font-mono tabular-nums truncate">
                              <span>{b.video_count || 0} वीडियो</span>
                              <span aria-hidden="true"> · </span>
                              <span>{b.pdf_count || 0} PDF</span>
                              <span aria-hidden="true"> · </span>
                              <span>{formatBytes(b.total_bytes || 0)}</span>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingBatch(b);
                                  setBatchModalOpen(true);
                                }}
                                title="संपादित करें"
                                className="p-1.5 rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDeleteConfirm({
                                    kind: 'batch',
                                    id: b.id,
                                    label: `बैच "${b.title}"`,
                                    alsoDeleteTelegram: false,
                                  })
                                }
                                title="हटाएँ"
                                className="p-1.5 rounded text-slate-500 hover:bg-red-50 hover:text-red-700"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* FILES & FOLDERS WORKSPACE */}
          {showFilesWorkspace && (
            <section className="space-y-5">
              {/* Subfolders Section (for Batch or General Drive) */}
              {(scope.mode === 'batch' || scope.mode === 'general') && !debouncedSearch && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-slate-800">
                      विषय व अध्याय फोल्डर ({childFolders.length})
                    </h2>
                    <div className="flex items-center gap-2">
                      {currentFolderId !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            const curr = folders.find((f) => f.id === currentFolderId);
                            setCurrentFolderId(curr?.parent_id ?? null);
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          ऊपर जाएँ
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setFolderDialog({ open: true, mode: 'create', name: '' })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 whitespace-nowrap"
                      >
                        <FolderPlus className="w-3.5 h-3.5 text-blue-700" />
                        नया फोल्डर
                      </button>
                    </div>
                  </div>

                  {childFolders.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                      {childFolders.map((folder) => (
                        <div
                          key={folder.id}
                          className="bg-white border border-slate-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2 hover:border-blue-300 transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentFolderId(folder.id);
                              setPage(1);
                            }}
                            className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                          >
                            <FolderIcon className="w-4 h-4 text-blue-700 shrink-0" />
                            <span className="text-sm font-medium text-slate-900 truncate">{folder.name}</span>
                          </button>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setFolderDialog({
                                  open: true,
                                  mode: 'rename',
                                  folder,
                                  name: folder.name,
                                })
                              }
                              title="नाम बदलें"
                              className="p-1 text-slate-400 hover:text-slate-700 rounded"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteConfirm({
                                  kind: 'folder',
                                  id: folder.id,
                                  label: `फोल्डर "${folder.name}"`,
                                  alsoDeleteTelegram: false,
                                })
                              }
                              title="हटाएँ"
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Filter & View Controls */}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl px-4 py-3">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
                  {(
                    [
                      { key: 'all', label: 'सभी' },
                      { key: 'video', label: 'वीडियो लेक्चर' },
                      { key: 'pdf', label: 'PDF नोट्स' },
                      { key: 'document', label: 'अन्य फाइलें' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => {
                        setTypeFilter(tab.key);
                        setPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        typeFilter === tab.key
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2.5">
                  <select
                    value={sortBy}
                    onChange={(e) => {
                      setSortBy(e.target.value as typeof sortBy);
                      setPage(1);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                  >
                    <option value="newest">सबसे नए पहले</option>
                    <option value="oldest">पुराने पहले</option>
                    <option value="name">नाम (A-Z)</option>
                    <option value="size_desc">सबसे बड़ी फाइल पहले</option>
                  </select>

                  <div className="inline-flex p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setViewLayout('grid')}
                      aria-label="ग्रिड व्यू"
                      className={`p-1.5 rounded-md ${
                        viewLayout === 'grid' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      <LayoutGrid className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewLayout('table')}
                      aria-label="सूची व्यू"
                      className={`p-1.5 rounded-md ${
                        viewLayout === 'table' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      <List className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Bulk Action Toolbar */}
              {selectedIds.length > 0 && (
                <div className="bg-slate-900 text-white rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium">{selectedIds.length} फाइलें चुनी गई हैं</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setMoveFileIds(selectedIds);
                        setMoveModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-xs font-semibold whitespace-nowrap"
                    >
                      <FolderInput className="w-3.5 h-3.5" />
                      फोल्डर / बैच में भेजें
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteConfirm({
                          kind: 'bulk-files',
                          ids: selectedIds,
                          label: `${selectedIds.length} चुनी गई फाइलें`,
                          alsoDeleteTelegram: false,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-semibold whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      हटाएँ
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="px-2.5 py-1.5 rounded-lg text-xs text-slate-300 hover:text-white whitespace-nowrap"
                    >
                      रद्द करें
                    </button>
                  </div>
                </div>
              )}

              {/* Files Content */}
              {loadingFiles ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {[1, 2, 3, 4, 5, 6].map((n) => (
                    <div key={n} className="h-32 rounded-xl bg-white border border-slate-200 animate-pulse" />
                  ))}
                </div>
              ) : files.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
                  <p className="text-base font-bold text-slate-900">यहाँ अभी कोई फाइल नहीं है</p>
                  <p className="text-sm text-slate-600 max-w-md mx-auto">
                    आप इस फोल्डर में 2 GB तक के वीडियो लेक्चर व PDF अपलोड कर सकते हैं, या पुराने Telegram चैनल से फाइलें सिंक कर सकते हैं।
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold whitespace-nowrap"
                    >
                      <Upload className="w-4 h-4" />
                      फाइल अपलोड करें
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTgModalTab('sync');
                        setTgModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-700 whitespace-nowrap"
                    >
                      <FolderSync className="w-4 h-4" />
                      Telegram से सिंक करें
                    </button>
                  </div>
                </div>
              ) : viewLayout === 'grid' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {files.map((item) => {
                    const checked = selectedIds.includes(item.id);
                    const progressPct =
                      item.duration_sec > 0
                        ? Math.min(100, Math.round((item.watched_sec / item.duration_sec) * 100))
                        : 0;
                    return (
                      <div
                        key={item.id}
                        className={`bg-white border rounded-xl p-4 flex flex-col justify-between gap-3 transition-colors ${
                          checked ? 'border-blue-600 ring-2 ring-blue-600/15' : 'border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelectFile(item.id)}
                            aria-label={`${item.title} चुनें`}
                            className="mt-1 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                          />

                          <button
                            type="button"
                            onClick={() => setActivePlayerFile(item)}
                            className="flex-1 min-w-0 text-left flex items-start gap-3"
                          >
                            <div
                              className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
                                item.file_type === 'video'
                                  ? 'bg-blue-50 text-blue-700'
                                  : item.file_type === 'pdf'
                                    ? 'bg-amber-50 text-amber-700'
                                    : item.file_type === 'audio'
                                      ? 'bg-emerald-50 text-emerald-700'
                                      : 'bg-slate-100 text-slate-700'
                              }`}
                            >
                              {item.file_type === 'video' ? (
                                <Video className="w-5 h-5" />
                              ) : item.file_type === 'audio' ? (
                                <Music className="w-5 h-5" />
                              ) : (
                                <FileText className="w-5 h-5" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              <h3 className="text-sm font-semibold text-slate-900 hover:text-blue-700 line-clamp-2">
                                {item.title}
                              </h3>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums">
                                <span>
                                  {item.file_type === 'video'
                                    ? 'वीडियो'
                                    : item.file_type === 'pdf'
                                      ? 'PDF'
                                      : 'फाइल'}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{formatBytes(item.size_bytes)}</span>
                                {item.duration_sec > 0 && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatDuration(item.duration_sec)}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </button>
                        </div>

                        {item.file_type === 'video' && progressPct > 0 && (
                          <div className="w-full h-1 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-blue-700" style={{ width: `${progressPct}%` }} />
                          </div>
                        )}

                        <div className="pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs text-slate-500">
                            {item.is_completed === 1 && (
                              <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                पूर्ण
                              </span>
                            )}
                            {item.is_completed !== 1 && <span>{formatDateHi(item.created_at)}</span>}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => setActivePlayerFile(item)}
                              title="खोलें / चलाएँ"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-100 hover:bg-blue-50 hover:text-blue-800 text-xs font-medium text-slate-700 whitespace-nowrap"
                            >
                              <Play className="w-3 h-3" />
                              खोलें
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleStarQuick(item)}
                              title="पसंदीदा"
                              className={`p-1.5 rounded hover:bg-slate-100 ${
                                item.is_starred === 1 ? 'text-amber-500' : 'text-slate-400'
                              }`}
                            >
                              <Star className={`w-3.5 h-3.5 ${item.is_starred === 1 ? 'fill-amber-500' : ''}`} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMoveFileIds([item.id]);
                                setMoveModalOpen(true);
                              }}
                              title="फोल्डर बदलें"
                              className="p-1.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                            >
                              <FolderInput className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenameFileDialog({ file: item, title: item.title })}
                              title="नाम बदलें"
                              className="p-1.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteConfirm({
                                  kind: 'file',
                                  id: item.id,
                                  label: `"${item.title}"`,
                                  alsoDeleteTelegram: false,
                                })
                              }
                              title="हटाएँ"
                              className="p-1.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* High-Density Table View */
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 bg-slate-50">
                        <th className="py-2.5 px-3 w-10">
                          <input
                            type="checkbox"
                            checked={selectedIds.length === files.length && files.length > 0}
                            onChange={(e) =>
                              setSelectedIds(e.target.checked ? files.map((f) => f.id) : [])
                            }
                            className="rounded border-slate-300"
                          />
                        </th>
                        <th className="py-2.5 px-3">नाम</th>
                        <th className="py-2.5 px-3">प्रकार</th>
                        <th className="py-2.5 px-3 text-right">अवधि</th>
                        <th className="py-2.5 px-3 text-right">आकार</th>
                        <th className="py-2.5 px-3 text-right">कार्रवाई</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {files.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-3">
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(item.id)}
                              onChange={() => toggleSelectFile(item.id)}
                              className="rounded border-slate-300"
                            />
                          </td>
                          <td className="py-2.5 px-3 max-w-md">
                            <button
                              type="button"
                              onClick={() => setActivePlayerFile(item)}
                              className="font-medium text-slate-900 hover:text-blue-700 truncate block max-w-full text-left"
                            >
                              {item.title}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {item.file_type === 'video' ? 'वीडियो' : item.file_type === 'pdf' ? 'PDF' : 'दस्तावेज़'}
                          </td>
                          <td className="py-2.5 px-3 text-right text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {item.duration_sec > 0 ? formatDuration(item.duration_sec) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right text-xs font-mono tabular-nums text-slate-700 whitespace-nowrap">
                            {formatBytes(item.size_bytes)}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setActivePlayerFile(item)}
                                className="px-2.5 py-1 rounded bg-slate-100 hover:bg-blue-50 text-xs font-medium text-slate-700 hover:text-blue-800"
                              >
                                खोलें
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setMoveFileIds([item.id]);
                                  setMoveModalOpen(true);
                                }}
                                className="p-1.5 text-slate-400 hover:text-slate-700 rounded"
                              >
                                <FolderInput className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setDeleteConfirm({
                                    kind: 'file',
                                    id: item.id,
                                    label: `"${item.title}"`,
                                    alsoDeleteTelegram: false,
                                  })
                                }
                                className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Pagination for 500 GB+ / thousands of files */}
              {filesTotal > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-slate-600">
                  <span className="font-mono tabular-nums">
                    कुल {filesTotal} फाइलें · पृष्ठ {page} / {filesTotalPages}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40 hover:bg-slate-50 font-medium"
                    >
                      पिछला
                    </button>
                    <button
                      type="button"
                      disabled={page >= filesTotalPages}
                      onClick={() => setPage((p) => Math.min(filesTotalPages, p + 1))}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40 hover:bg-slate-50 font-medium"
                    >
                      अगला
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <TelegramSetupModal
        open={tgModalOpen}
        status={tgStatus}
        batches={batches}
        activeBatchId={scope.mode === 'batch' ? scope.batchId : null}
        activeFolderId={currentFolderId}
        folders={folders}
        initialTab={tgModalTab}
        onClose={() => setTgModalOpen(false)}
        onStatusChange={refreshTelegram}
        onSyncedFiles={async () => {
          await Promise.all([refreshStatsAndBatches(), refreshFiles()]);
        }}
      />

      <BatchModal
        open={batchModalOpen}
        editingBatch={editingBatch}
        onClose={() => setBatchModalOpen(false)}
        onSaved={() => {
          refreshStatsAndBatches();
        }}
      />

      <MoveFilesModal
        open={moveModalOpen}
        fileIds={moveFileIds}
        batches={batches}
        initialBatchId={scope.mode === 'batch' ? scope.batchId : null}
        onClose={() => setMoveModalOpen(false)}
        onMoved={async () => {
          setSelectedIds([]);
          await Promise.all([refreshFiles(), refreshStatsAndBatches()]);
        }}
      />

      <PlayerModal
        file={activePlayerFile}
        relatedFiles={files}
        onClose={() => setActivePlayerFile(null)}
        onSelectFile={(next) => setActivePlayerFile(next)}
        onFileUpdated={(updated) => {
          setActivePlayerFile(updated);
          setFiles((prev) => prev.map((f) => (f.id === updated.id ? updated : f)));
          refreshStatsAndBatches();
        }}
      />

      <UploadDrawer
        tasks={uploadTasks}
        onPause={handlePauseTask}
        onResume={handleResumeTask}
        onCancel={handleCancelTask}
        onClearFinished={() =>
          setUploadTasks((prev) =>
            prev.filter((t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'paused' || t.status === 'committing'),
          )
        }
      />

      {/* Folder Create/Rename Dialog */}
      {folderDialog.open && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              {folderDialog.mode === 'create' ? 'नया फोल्डर / अध्याय बनाएँ' : 'फोल्डर का नाम बदलें'}
            </h3>
            <form onSubmit={handleSaveFolderDialog} className="space-y-4">
              <input
                type="text"
                autoFocus
                required
                value={folderDialog.name}
                onChange={(e) => setFolderDialog((d) => ({ ...d, name: e.target.value }))}
                placeholder="उदा. Chapter 1: Electrostatics"
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setFolderDialog({ open: false, mode: 'create', name: '' })}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
                >
                  रद्द करें
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                >
                  सेव करें
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* File Rename Dialog */}
      {renameFileDialog.file && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">फाइल / लेक्चर का नाम बदलें</h3>
            <form onSubmit={handleSaveRenameFile} className="space-y-4">
              <input
                type="text"
                autoFocus
                required
                value={renameFileDialog.title}
                onChange={(e) => setRenameFileDialog((d) => ({ ...d, title: e.target.value }))}
                className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameFileDialog({ file: null, title: '' })}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
                >
                  रद्द करें
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold"
                >
                  नाम सेव करें
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-slate-900">हटाने की पुष्टि करें</h3>
            <p className="text-sm text-slate-600">
              क्या आप वाकई <strong>{deleteConfirm.label}</strong> को हटाना चाहते हैं?
            </p>
            {(deleteConfirm.kind === 'file' || deleteConfirm.kind === 'bulk-files') && (
              <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={deleteConfirm.alsoDeleteTelegram}
                  onChange={(e) =>
                    setDeleteConfirm((d) => (d ? { ...d, alsoDeleteTelegram: e.target.checked } : d))
                  }
                  className="rounded border-slate-300 text-red-600"
                />
                <span>Telegram चैनल से भी हमेशा के लिए हटाएँ</span>
              </label>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50"
              >
                रद्द करें
              </button>
              <button
                type="button"
                onClick={handleExecuteDelete}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold"
              >
                हटाएँ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
