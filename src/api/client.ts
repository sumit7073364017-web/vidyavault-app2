import {
  isPasscodeConfigured,
  setupPasscode as setupLocalPasscode,
  verifyPasscode as verifyLocalPasscode,
} from '../services/authStore.ts';
import {
  connectBotTelegram,
  createBrowserPrivateChannel,
  deleteBrowserTelegramMessage,
  detectBotChannelsFromUpdates,
  disconnectBrowserTelegram,
  getBotFileDirectUrl,
  getBrowserTelegramStatus,
  initTelegramServiceWorkerBridge,
  isBotModeConfigured,
  listBrowserTelegramDialogs,
  setBrowserTargetChat,
  startBrowserTelegramLogin,
  switchBotChannel,
  syncBrowserTelegramBatch,
  uploadFileViaBot,
  uploadPartFromBrowser,
  verifyBrowserTelegram2FA,
  verifyBrowserTelegramOtp,
  commitUploadFromBrowser,
} from '../services/telegramClient.ts';
import {
  bulkMoveFileRecords,
  createBatchRecord,
  createFolderRecord,
  deleteBatchRecord,
  deleteFileRecords,
  deleteFolderRecord,
  exportLibraryJson,
  getAllBatches,
  getVaultStats,
  importLibraryJson,
  listFolderRecords,
  queryFileRecords,
  updateBatchRecord,
  updateFileRecord,
  updateFolderRecord,
} from '../services/vaultDb.ts';

let sessionUnlocked = false;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  sessionUnlocked = Boolean(token);
}

export function getAuthToken(): string | null {
  return sessionUnlocked ? 'local-owner-session' : null;
}

export function setUnauthorizedHandler(cb: () => void): void {
  onUnauthorizedCallback = cb;
}

export function triggerLock(): void {
  sessionUnlocked = false;
  if (onUnauthorizedCallback) onUnauthorizedCallback();
}

export const api = {
  getAuthStatus: async () => {
    initTelegramServiceWorkerBridge();
    return {
      configured: isPasscodeConfigured(),
      envLocked: false,
    };
  },

  setupPasscode: async (passcode: string) => {
    await setupLocalPasscode(passcode);
    sessionUnlocked = true;
    return { token: 'local-owner-session' };
  },

  login: async (passcode: string) => {
    const ok = await verifyLocalPasscode(passcode);
    if (!ok) {
      throw new Error('गलत पासकोड। कृपया सही पासकोड डालें।');
    }
    sessionUnlocked = true;
    return { token: 'local-owner-session' };
  },

  getStats: () => getVaultStats(),

  listBatches: () => getAllBatches(),
  createBatch: (payload: {
    title: string;
    subtitle: string;
    coverKey: 'lecture' | 'notes' | 'archive';
    telegramChatId?: string;
  }) => createBatchRecord(payload),
  updateBatch: (
    id: number,
    payload: { title?: string; subtitle?: string; coverKey?: 'lecture' | 'notes' | 'archive' },
  ) => updateBatchRecord(id, payload),
  deleteBatch: (id: number) => deleteBatchRecord(id).then(() => ({ ok: true })),

  listFolders: (batchId: number | 'general' | null) => listFolderRecords(batchId),
  createFolder: (payload: { name: string; batchId: number | null; parentId: number | null }) =>
    createFolderRecord(payload),
  updateFolder: (id: number, payload: { name?: string; parentId?: number | null }) =>
    updateFolderRecord(id, payload),
  deleteFolder: (id: number) => deleteFolderRecord(id).then(() => ({ ok: true })),

  listFiles: (params: {
    batchId?: number | 'general' | null;
    folderId?: number | 'root' | 'all';
    type?: string;
    starred?: boolean;
    search?: string;
    sort?: string;
    page?: number;
    limit?: number;
  }) => queryFileRecords(params),

  updateFile: (
    id: number,
    payload: {
      title?: string;
      notes?: string;
      batchId?: number | null;
      folderId?: number | null;
      watchedSec?: number;
      isCompleted?: boolean;
      isStarred?: boolean;
    },
  ) => updateFileRecord(id, payload),

  bulkMoveFiles: (fileIds: number[], batchId: number | null, folderId: number | null) =>
    bulkMoveFileRecords(fileIds, batchId, folderId).then(() => ({ ok: true, moved: fileIds.length })),

  bulkDeleteFiles: async (fileIds: number[], alsoDeleteTelegram: boolean) => {
    const deletedRows = await deleteFileRecords(fileIds);
    if (alsoDeleteTelegram) {
      for (const row of deletedRows) {
        await deleteBrowserTelegramMessage(row.telegram_chat_id, row.telegram_message_id);
      }
    }
    return { ok: true, deleted: deletedRows.length };
  },

  deleteFile: async (id: number, alsoDeleteTelegram: boolean) => {
    const deletedRows = await deleteFileRecords([id]);
    if (alsoDeleteTelegram && deletedRows[0]) {
      await deleteBrowserTelegramMessage(
        deletedRows[0].telegram_chat_id,
        deletedRows[0].telegram_message_id,
      );
    }
    return { ok: true };
  },

  getMediaTicket: async (id: number) => {
    initTelegramServiceWorkerBridge();
    return { ticket: String(id) };
  },

  getTelegramStatus: () => getBrowserTelegramStatus(),
  isBotMode: () => isBotModeConfigured(),
  connectBotTelegram: (botToken: string, channelId: string) =>
    connectBotTelegram(botToken, channelId),
  detectBotChannels: (botToken: string) => detectBotChannelsFromUpdates(botToken),
  switchBotChannel: (channelId: string) => switchBotChannel(channelId),
  sendTelegramCode: (apiId: number, apiHash: string, phoneNumber: string) =>
    startBrowserTelegramLogin(apiId, apiHash, phoneNumber),
  verifyTelegramCode: (code: string) => verifyBrowserTelegramOtp(code),
  verifyTelegram2FA: (password: string) =>
    verifyBrowserTelegram2FA(password).then((user) => ({ connected: true, user })),
  disconnectTelegram: () => disconnectBrowserTelegram().then(() => ({ ok: true })),
  listTelegramChats: () => listBrowserTelegramDialogs().then((chats) => ({ chats })),
  setTargetChat: async (chatId: string, chatTitle: string) => {
    setBrowserTargetChat(chatId, chatTitle);
    return { ok: true };
  },
  createPrivateChannel: (title: string, about: string) =>
    createBrowserPrivateChannel(title, about).then((channel) => ({ channel })),

  syncTelegramBatch: (payload: {
    chatId: string;
    batchId: number | null;
    folderId: number | null;
    offsetId: number;
    limit?: number;
  }) => syncBrowserTelegramBatch(payload),

  uploadBotFile: (payload: {
    file: File;
    title: string;
    durationSec: number;
    targetChatId: string;
    batchId: number | null;
    folderId: number | null;
    onProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
  }) => uploadFileViaBot(payload),

  getBotMediaUrl: (fileRow: import('../types.ts').FileItem) => getBotFileDirectUrl(fileRow),

  uploadPartRaw: async (
    fileId: string,
    partIndex: number,
    totalParts: number,
    isBig: boolean,
    chunk: ArrayBuffer,
    signal?: AbortSignal,
  ): Promise<void> => {
    if (signal?.aborted) {
      throw new Error('अपलोड रद्द किया गया');
    }
    await uploadPartFromBrowser(fileId, partIndex, totalParts, isBig, chunk);
  },

  commitUpload: (payload: {
    fileId: string;
    totalParts: number;
    isBig: boolean;
    fileName: string;
    title: string;
    mimeType: string;
    fileSize: number;
    durationSec: number;
    targetChatId: string;
    batchId: number | null;
    folderId: number | null;
    notes?: string;
  }) => commitUploadFromBrowser(payload),

  exportBackup: () => exportLibraryJson(),
  importBackup: (json: string) => importLibraryJson(json),
};
