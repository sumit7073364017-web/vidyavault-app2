import type { Batch, FileItem, FileType, Folder, VaultStats } from '../types.ts';

const DB_NAME = 'vidyavault_browser_db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('batches')) {
        db.createObjectStore('batches', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('folders')) {
        const folderStore = db.createObjectStore('folders', { keyPath: 'id', autoIncrement: true });
        folderStore.createIndex('batch_id', 'batch_id', { unique: false });
      }
      if (!db.objectStoreNames.contains('files')) {
        const fileStore = db.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
        fileStore.createIndex('batch_id', 'batch_id', { unique: false });
        fileStore.createIndex('folder_id', 'folder_id', { unique: false });
        fileStore.createIndex('tg_key', ['telegram_chat_id', 'telegram_message_id'], { unique: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB खोलने में त्रुटि हुई।'));
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('डेटाबेस त्रुटि'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('ट्रांज़ैक्शन त्रुटि'));
    tx.onabort = () => reject(tx.error || new Error('ट्रांज़ैक्शन रद्द'));
  });
}

export async function getAllBatches(): Promise<Batch[]> {
  const db = await openDb();
  const tx = db.transaction(['batches', 'files'], 'readonly');
  const [batches, files] = await Promise.all([
    reqToPromise(tx.objectStore('batches').getAll()) as Promise<Batch[]>,
    reqToPromise(tx.objectStore('files').getAll()) as Promise<FileItem[]>,
  ]);

  const counts = new Map<number, { file_count: number; video_count: number; pdf_count: number; total_bytes: number }>();
  for (const f of files) {
    if (f.batch_id === null) continue;
    const entry = counts.get(f.batch_id) || { file_count: 0, video_count: 0, pdf_count: 0, total_bytes: 0 };
    entry.file_count++;
    if (f.file_type === 'video') entry.video_count++;
    if (f.file_type === 'pdf') entry.pdf_count++;
    entry.total_bytes += f.size_bytes || 0;
    counts.set(f.batch_id, entry);
  }

  return batches
    .map((b) => ({
      ...b,
      ...(counts.get(b.id) || { file_count: 0, video_count: 0, pdf_count: 0, total_bytes: 0 }),
    }))
    .sort((a, b) => b.created_at - a.created_at);
}

export async function createBatchRecord(input: {
  title: string;
  subtitle: string;
  coverKey: 'lecture' | 'notes' | 'archive';
  telegramChatId?: string;
}): Promise<Batch> {
  const db = await openDb();
  const tx = db.transaction('batches', 'readwrite');
  const store = tx.objectStore('batches');
  const record: Omit<Batch, 'id'> = {
    title: input.title.trim(),
    subtitle: input.subtitle.trim().slice(0, 200),
    cover_key: input.coverKey,
    telegram_chat_id: (input.telegramChatId || '').trim(),
    created_at: Date.now(),
  };
  const id = (await reqToPromise(store.add(record))) as number;
  await txDone(tx);
  return { id, ...record };
}

export async function updateBatchRecord(
  id: number,
  patch: { title?: string; subtitle?: string; coverKey?: 'lecture' | 'notes' | 'archive' },
): Promise<Batch> {
  const db = await openDb();
  const tx = db.transaction('batches', 'readwrite');
  const store = tx.objectStore('batches');
  const existing = (await reqToPromise(store.get(id))) as Batch | undefined;
  if (!existing) throw new Error('बैच नहीं मिला।');
  const updated: Batch = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim() : existing.title,
    subtitle: patch.subtitle !== undefined ? patch.subtitle.trim() : existing.subtitle,
    cover_key: patch.coverKey || existing.cover_key,
  };
  await reqToPromise(store.put(updated));
  await txDone(tx);
  return updated;
}

export async function deleteBatchRecord(id: number): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['batches', 'folders', 'files'], 'readwrite');
  tx.objectStore('batches').delete(id);

  const folders = (await reqToPromise(tx.objectStore('folders').getAll())) as Folder[];
  for (const folder of folders) {
    if (folder.batch_id === id) {
      tx.objectStore('folders').delete(folder.id);
    }
  }

  const files = (await reqToPromise(tx.objectStore('files').getAll())) as FileItem[];
  for (const file of files) {
    if (file.batch_id === id) {
      tx.objectStore('files').put({ ...file, batch_id: null, folder_id: null });
    }
  }
  await txDone(tx);
}

export async function listFolderRecords(batchId: number | 'general' | null): Promise<Folder[]> {
  const db = await openDb();
  const tx = db.transaction('folders', 'readonly');
  const all = (await reqToPromise(tx.objectStore('folders').getAll())) as Folder[];
  let filtered = all;
  if (batchId === 'general') {
    filtered = all.filter((f) => f.batch_id === null);
  } else if (typeof batchId === 'number') {
    filtered = all.filter((f) => f.batch_id === batchId);
  }
  return filtered.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

export async function createFolderRecord(input: {
  name: string;
  batchId: number | null;
  parentId: number | null;
}): Promise<Folder> {
  const db = await openDb();
  const tx = db.transaction('folders', 'readwrite');
  const record: Omit<Folder, 'id'> = {
    name: input.name.trim().slice(0, 100),
    batch_id: input.batchId,
    parent_id: input.parentId,
    sort_order: 0,
    created_at: Date.now(),
  };
  const id = (await reqToPromise(tx.objectStore('folders').add(record))) as number;
  await txDone(tx);
  return { id, ...record };
}

export async function updateFolderRecord(id: number, patch: { name?: string; parentId?: number | null }): Promise<Folder> {
  const db = await openDb();
  const tx = db.transaction('folders', 'readwrite');
  const store = tx.objectStore('folders');
  const existing = (await reqToPromise(store.get(id))) as Folder | undefined;
  if (!existing) throw new Error('फोल्डर नहीं मिला।');
  const updated: Folder = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    parent_id: patch.parentId !== undefined ? patch.parentId : existing.parent_id,
  };
  await reqToPromise(store.put(updated));
  await txDone(tx);
  return updated;
}

export async function deleteFolderRecord(id: number): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['folders', 'files'], 'readwrite');
  const allFolders = (await reqToPromise(tx.objectStore('folders').getAll())) as Folder[];

  const toDelete = new Set<number>([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of allFolders) {
      if (f.parent_id !== null && toDelete.has(f.parent_id) && !toDelete.has(f.id)) {
        toDelete.add(f.id);
        changed = true;
      }
    }
  }
  for (const fid of toDelete) {
    tx.objectStore('folders').delete(fid);
  }

  const allFiles = (await reqToPromise(tx.objectStore('files').getAll())) as FileItem[];
  for (const file of allFiles) {
    if (file.folder_id !== null && toDelete.has(file.folder_id)) {
      tx.objectStore('files').put({ ...file, folder_id: null });
    }
  }
  await txDone(tx);
}

export async function getVaultStats(): Promise<VaultStats> {
  const db = await openDb();
  const tx = db.transaction(['batches', 'files'], 'readonly');
  const [batches, files] = await Promise.all([
    reqToPromise(tx.objectStore('batches').getAll()) as Promise<Batch[]>,
    reqToPromise(tx.objectStore('files').getAll()) as Promise<FileItem[]>,
  ]);

  let totalBytes = 0;
  let videoCount = 0;
  let pdfCount = 0;
  let completedVideos = 0;

  for (const f of files) {
    totalBytes += f.size_bytes || 0;
    if (f.file_type === 'video') {
      videoCount++;
      if (f.is_completed === 1) completedVideos++;
    } else if (f.file_type === 'pdf') {
      pdfCount++;
    }
  }

  return {
    totalFiles: files.length,
    totalBytes,
    videoCount,
    pdfCount,
    completedVideos,
    batchCount: batches.length,
  };
}

export async function queryFileRecords(params: {
  batchId?: number | 'general' | null;
  folderId?: number | 'root' | 'all';
  type?: string;
  starred?: boolean;
  search?: string;
  sort?: string;
  page?: number;
  limit?: number;
}): Promise<{
  items: FileItem[];
  total: number;
  totalBytes: number;
  page: number;
  limit: number;
  totalPages: number;
}> {
  const db = await openDb();
  const tx = db.transaction('files', 'readonly');
  let list = (await reqToPromise(tx.objectStore('files').getAll())) as FileItem[];

  if (params.batchId === 'general') {
    list = list.filter((f) => f.batch_id === null);
  } else if (typeof params.batchId === 'number') {
    list = list.filter((f) => f.batch_id === params.batchId);
  }

  if (params.folderId === 'root') {
    list = list.filter((f) => f.folder_id === null);
  } else if (typeof params.folderId === 'number') {
    list = list.filter((f) => f.folder_id === params.folderId);
  }

  if (params.type && ['video', 'pdf', 'audio', 'document'].includes(params.type)) {
    list = list.filter((f) => f.file_type === params.type);
  }

  if (params.starred) {
    list = list.filter((f) => f.is_starred === 1);
  }

  if (params.search && params.search.trim().length > 0) {
    const q = params.search.trim().toLowerCase();
    list = list.filter(
      (f) =>
        f.title.toLowerCase().includes(q) ||
        f.original_name.toLowerCase().includes(q) ||
        f.notes.toLowerCase().includes(q),
    );
  }

  const sort = params.sort || 'newest';
  list.sort((a, b) => {
    if (sort === 'oldest') return a.created_at - b.created_at || a.id - b.id;
    if (sort === 'name') return a.title.localeCompare(b.title);
    if (sort === 'size_desc') return b.size_bytes - a.size_bytes;
    return b.created_at - a.created_at || b.id - a.id;
  });

  const total = list.length;
  const totalBytes = list.reduce((acc, f) => acc + (f.size_bytes || 0), 0);
  const limit = Math.min(100, Math.max(10, params.limit || 40));
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(totalPages, Math.max(1, params.page || 1));
  const start = (page - 1) * limit;

  return {
    items: list.slice(start, start + limit),
    total,
    totalBytes,
    page,
    limit,
    totalPages,
  };
}

export async function getFileRecordById(id: number): Promise<FileItem | null> {
  const db = await openDb();
  const tx = db.transaction('files', 'readonly');
  const row = (await reqToPromise(tx.objectStore('files').get(id))) as FileItem | undefined;
  return row || null;
}

export async function insertFileRecord(input: {
  batchId: number | null;
  folderId: number | null;
  title: string;
  originalName: string;
  fileType: FileType;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  telegramChatId: string;
  telegramMessageId: number;
  telegramFileId?: string;
  notes?: string;
  createdAt?: number;
}): Promise<FileItem> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  const record: Omit<FileItem, 'id'> = {
    batch_id: input.batchId,
    folder_id: input.folderId,
    title: input.title.slice(0, 180),
    original_name: input.originalName.slice(0, 220),
    file_type: input.fileType,
    mime_type: input.mimeType,
    size_bytes: input.sizeBytes,
    duration_sec: Math.round(input.durationSec || 0),
    telegram_chat_id: input.telegramChatId,
    telegram_message_id: input.telegramMessageId,
    ...(input.telegramFileId ? { telegram_file_id: input.telegramFileId } : {}),
    notes: input.notes || '',
    watched_sec: 0,
    is_completed: 0,
    is_starred: 0,
    created_at: input.createdAt || Date.now(),
  };
  const id = (await reqToPromise(tx.objectStore('files').add(record))) as number;
  await txDone(tx);
  return { id, ...record };
}

export async function insertSyncedFilesIgnoreDuplicates(
  items: Array<{
    batchId: number | null;
    folderId: number | null;
    title: string;
    originalName: string;
    fileType: FileType;
    mimeType: string;
    sizeBytes: number;
    durationSec: number;
    telegramChatId: string;
    telegramMessageId: number;
    telegramFileId?: string;
    createdAt: number;
  }>,
): Promise<{ importedCount: number; skippedCount: number }> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  const store = tx.objectStore('files');
  const tgIndex = store.index('tg_key');

  let importedCount = 0;
  let skippedCount = 0;

  for (const item of items) {
    const existing = await reqToPromise(tgIndex.get([item.telegramChatId, item.telegramMessageId]));
    if (existing) {
      skippedCount++;
      continue;
    }
    const record: Omit<FileItem, 'id'> = {
      batch_id: item.batchId,
      folder_id: item.folderId,
      title: item.title.slice(0, 180),
      original_name: item.originalName.slice(0, 220),
      file_type: item.fileType,
      mime_type: item.mimeType,
      size_bytes: item.sizeBytes,
      duration_sec: Math.round(item.durationSec || 0),
      telegram_chat_id: item.telegramChatId,
      telegram_message_id: item.telegramMessageId,
      ...(item.telegramFileId ? { telegram_file_id: item.telegramFileId } : {}),
      notes: '',
      watched_sec: 0,
      is_completed: 0,
      is_starred: 0,
      created_at: item.createdAt,
    };
    store.add(record);
    importedCount++;
  }

  await txDone(tx);
  return { importedCount, skippedCount };
}

export async function updateFileRecord(
  id: number,
  patch: {
    title?: string;
    notes?: string;
    batchId?: number | null;
    folderId?: number | null;
    watchedSec?: number;
    isCompleted?: boolean;
    isStarred?: boolean;
  },
): Promise<FileItem> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  const store = tx.objectStore('files');
  const existing = (await reqToPromise(store.get(id))) as FileItem | undefined;
  if (!existing) throw new Error('फाइल नहीं मिली।');

  const updated: FileItem = {
    ...existing,
    title: patch.title !== undefined ? patch.title.trim().slice(0, 180) || existing.title : existing.title,
    notes: patch.notes !== undefined ? patch.notes.slice(0, 5000) : existing.notes,
    batch_id: patch.batchId !== undefined ? patch.batchId : existing.batch_id,
    folder_id: patch.folderId !== undefined ? patch.folderId : existing.folder_id,
    watched_sec:
      patch.watchedSec !== undefined && patch.watchedSec >= 0
        ? Math.round(patch.watchedSec)
        : existing.watched_sec,
    is_completed: patch.isCompleted !== undefined ? (patch.isCompleted ? 1 : 0) : existing.is_completed,
    is_starred: patch.isStarred !== undefined ? (patch.isStarred ? 1 : 0) : existing.is_starred,
  };
  await reqToPromise(store.put(updated));
  await txDone(tx);
  return updated;
}

export async function bulkMoveFileRecords(
  fileIds: number[],
  batchId: number | null,
  folderId: number | null,
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  const store = tx.objectStore('files');
  for (const id of fileIds) {
    const existing = (await reqToPromise(store.get(id))) as FileItem | undefined;
    if (existing) {
      store.put({ ...existing, batch_id: batchId, folder_id: folderId });
    }
  }
  await txDone(tx);
}

export async function deleteFileRecords(ids: number[]): Promise<FileItem[]> {
  const db = await openDb();
  const tx = db.transaction('files', 'readwrite');
  const store = tx.objectStore('files');
  const deleted: FileItem[] = [];
  for (const id of ids) {
    const row = (await reqToPromise(store.get(id))) as FileItem | undefined;
    if (row) {
      deleted.push(row);
      store.delete(id);
    }
  }
  await txDone(tx);
  return deleted;
}

export async function exportLibraryJson(): Promise<string> {
  const db = await openDb();
  const tx = db.transaction(['batches', 'folders', 'files'], 'readonly');
  const [batches, folders, files] = await Promise.all([
    reqToPromise(tx.objectStore('batches').getAll()),
    reqToPromise(tx.objectStore('folders').getAll()),
    reqToPromise(tx.objectStore('files').getAll()),
  ]);
  return JSON.stringify({ version: 1, exportedAt: Date.now(), batches, folders, files }, null, 2);
}

export async function importLibraryJson(jsonStr: string): Promise<{ batches: number; folders: number; files: number }> {
  const parsed = JSON.parse(jsonStr) as {
    batches?: Batch[];
    folders?: Folder[];
    files?: FileItem[];
  };
  const db = await openDb();
  const tx = db.transaction(['batches', 'folders', 'files'], 'readwrite');

  let bCount = 0;
  let fCount = 0;
  let fileCount = 0;

  if (Array.isArray(parsed.batches)) {
    const bStore = tx.objectStore('batches');
    for (const b of parsed.batches) {
      if (b && typeof b.title === 'string') {
        bStore.put(b);
        bCount++;
      }
    }
  }
  if (Array.isArray(parsed.folders)) {
    const foStore = tx.objectStore('folders');
    for (const fo of parsed.folders) {
      if (fo && typeof fo.name === 'string') {
        foStore.put(fo);
        fCount++;
      }
    }
  }
  if (Array.isArray(parsed.files)) {
    const fiStore = tx.objectStore('files');
    for (const fi of parsed.files) {
      if (fi && typeof fi.telegram_message_id === 'number') {
        fiStore.put(fi);
        fileCount++;
      }
    }
  }
  await txDone(tx);
  return { batches: bCount, folders: fCount, files: fileCount };
}
