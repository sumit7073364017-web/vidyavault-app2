import bigInt from 'big-integer';
import type { Request, Response } from 'express';
import { Api, TelegramClient, sessions } from 'telegram';
import { deleteConfig, getConfig, setConfig } from './db.ts';
import type { FileRow } from './db.ts';

const { StringSession } = sessions;

const CFG_API_ID = 'tg_api_id';
const CFG_API_HASH = 'tg_api_hash';
const CFG_SESSION = 'tg_session';
const CFG_TARGET_CHAT_ID = 'tg_target_chat_id';
const CFG_TARGET_CHAT_TITLE = 'tg_target_chat_title';

let activeClient: TelegramClient | null = null;
let connectPromise: Promise<TelegramClient | null> | null = null;

interface PendingLogin {
  client: TelegramClient;
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash: string;
}

let pendingLogin: PendingLogin | null = null;

export interface TelegramUserSummary {
  id: string;
  firstName: string;
  lastName: string;
  username: string;
  phone: string;
}

export interface TelegramStatusResult {
  connected: boolean;
  configured: boolean;
  user: TelegramUserSummary | null;
  targetChatId: string;
  targetChatTitle: string;
  error?: string;
}

function formatUser(me: Api.User): TelegramUserSummary {
  return {
    id: String(me.id),
    firstName: me.firstName || '',
    lastName: me.lastName || '',
    username: me.username || '',
    phone: me.phone || '',
  };
}

export async function getConnectedClient(): Promise<TelegramClient | null> {
  if (activeClient && activeClient.connected) {
    return activeClient;
  }
  if (connectPromise) {
    return connectPromise;
  }

  const savedSession = getConfig(CFG_SESSION);
  const savedApiId = Number(getConfig(CFG_API_ID) || '0');
  const savedApiHash = getConfig(CFG_API_HASH) || '';

  if (!savedSession || !savedApiId || !savedApiHash) {
    return null;
  }

  connectPromise = (async () => {
    try {
      const client = new TelegramClient(new StringSession(savedSession), savedApiId, savedApiHash, {
        connectionRetries: 5,
      });
      await client.connect();
      const authorized = await client.isUserAuthorized();
      if (!authorized) {
        await client.disconnect();
        return null;
      }
      activeClient = client;
      return client;
    } catch (err) {
      console.error('Telegram auto-reconnect failed:', err instanceof Error ? err.message : err);
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export async function getTelegramStatus(): Promise<TelegramStatusResult> {
  const targetChatId = getConfig(CFG_TARGET_CHAT_ID) || 'me';
  const targetChatTitle = getConfig(CFG_TARGET_CHAT_TITLE) || 'Saved Messages (मेरा प्राइवेट क्लाउड)';
  const savedSession = getConfig(CFG_SESSION);
  const configured = Boolean(savedSession);

  if (!configured) {
    return {
      connected: false,
      configured: false,
      user: null,
      targetChatId,
      targetChatTitle,
    };
  }

  try {
    const client = await getConnectedClient();
    if (!client) {
      return {
        connected: false,
        configured: true,
        user: null,
        targetChatId,
        targetChatTitle,
        error: 'Telegram सेशन समाप्त हो गया है, कृपया फिर से लॉगिन करें।',
      };
    }
    const me = await client.getMe();
    if (me instanceof Api.User) {
      return {
        connected: true,
        configured: true,
        user: formatUser(me),
        targetChatId,
        targetChatTitle,
      };
    }
    return {
      connected: false,
      configured: true,
      user: null,
      targetChatId,
      targetChatTitle,
    };
  } catch (err) {
    return {
      connected: false,
      configured: true,
      user: null,
      targetChatId,
      targetChatTitle,
      error: err instanceof Error ? err.message : 'Telegram से जुड़ने में त्रुटि हुई।',
    };
  }
}

export async function startTelegramLogin(
  apiId: number,
  apiHash: string,
  phoneNumber: string,
): Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }> {
  if (pendingLogin) {
    try {
      await pendingLogin.client.disconnect();
    } catch {
      // ignore cleanup errors
    }
    pendingLogin = null;
  }

  const client = new TelegramClient(new StringSession(''), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();
  const res = await client.sendCode({ apiId, apiHash }, phoneNumber);
  pendingLogin = {
    client,
    apiId,
    apiHash,
    phoneNumber,
    phoneCodeHash: res.phoneCodeHash,
  };
  return {
    phoneCodeHash: res.phoneCodeHash,
    isCodeViaApp: res.isCodeViaApp,
  };
}

async function finalizeSession(client: TelegramClient, apiId: number, apiHash: string): Promise<TelegramUserSummary> {
  const rawSession = client.session.save() as unknown;
  const sessionString = typeof rawSession === 'string' ? rawSession : '';
  setConfig(CFG_API_ID, String(apiId));
  setConfig(CFG_API_HASH, apiHash);
  setConfig(CFG_SESSION, sessionString);
  if (!getConfig(CFG_TARGET_CHAT_ID)) {
    setConfig(CFG_TARGET_CHAT_ID, 'me');
    setConfig(CFG_TARGET_CHAT_TITLE, 'Saved Messages (मेरा प्राइवेट क्लाउड)');
  }
  activeClient = client;
  pendingLogin = null;
  const me = await client.getMe();
  if (!(me instanceof Api.User)) {
    throw new Error('Telegram प्रोफाइल पढ़ने में त्रुटि हुई।');
  }
  return formatUser(me);
}

export async function verifyTelegramOtp(
  phoneCode: string,
): Promise<{ needs2FA: boolean; user?: TelegramUserSummary }> {
  if (!pendingLogin) {
    throw new Error('पहले फ़ोन नंबर और API विवरण भेजें।');
  }
  const { client, apiId, apiHash, phoneNumber, phoneCodeHash } = pendingLogin;
  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber,
        phoneCodeHash,
        phoneCode: phoneCode.trim(),
      }),
    );
    const user = await finalizeSession(client, apiId, apiHash);
    return { needs2FA: false, user };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes('SESSION_PASSWORD_NEEDED')) {
      return { needs2FA: true };
    }
    throw err;
  }
}

export async function verifyTelegram2FA(password: string): Promise<TelegramUserSummary> {
  if (!pendingLogin) {
    throw new Error('2FA के लिए सक्रिय लॉगिन सत्र नहीं मिला। कृपया दोबारा कोड भेजें।');
  }
  const { client, apiId, apiHash } = pendingLogin;
  await client.signInWithPassword(
    { apiId, apiHash },
    {
      password: async () => password,
      onError: (err) => {
        throw err;
      },
    },
  );
  return finalizeSession(client, apiId, apiHash);
}

export async function disconnectTelegram(): Promise<void> {
  if (activeClient) {
    try {
      await activeClient.disconnect();
    } catch {
      // ignore disconnect error
    }
    activeClient = null;
  }
  deleteConfig(CFG_SESSION);
  deleteConfig(CFG_API_ID);
  deleteConfig(CFG_API_HASH);
}

export interface TelegramDialogSummary {
  id: string;
  title: string;
  type: 'saved' | 'channel' | 'group';
  canPost: boolean;
}

export async function listTelegramDialogs(): Promise<TelegramDialogSummary[]> {
  const client = await getConnectedClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है।');
  }
  const dialogs = await client.getDialogs({ limit: 60 });
  const results: TelegramDialogSummary[] = [
    {
      id: 'me',
      title: 'Saved Messages (मेरा प्राइवेट क्लाउड)',
      type: 'saved',
      canPost: true,
    },
  ];

  for (const d of dialogs) {
    if (!d.entity || !d.id) continue;
    if (d.isChannel) {
      const ch = d.entity as Api.Channel;
      const canPost = Boolean(ch.creator || ch.adminRights?.postMessages || ch.megagroup);
      results.push({
        id: d.id.toString(),
        title: d.title || 'Unnamed Channel',
        type: ch.megagroup ? 'group' : 'channel',
        canPost,
      });
    } else if (d.isGroup) {
      results.push({
        id: d.id.toString(),
        title: d.title || 'Unnamed Group',
        type: 'group',
        canPost: true,
      });
    }
  }
  return results;
}

export function setTargetStorageChat(chatId: string, chatTitle: string): void {
  setConfig(CFG_TARGET_CHAT_ID, chatId);
  setConfig(CFG_TARGET_CHAT_TITLE, chatTitle);
}

export async function createPrivateStorageChannel(
  title: string,
  about: string,
): Promise<TelegramDialogSummary> {
  const client = await getConnectedClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है।');
  }
  const updates = await client.invoke(
    new Api.channels.CreateChannel({
      title: title.trim(),
      about: about.trim() || 'VidyaVault निजी स्टडी और मीडिया क्लाउड स्टोरेज',
      broadcast: true,
    }),
  );

  let channelId = '';
  if ('chats' in updates && Array.isArray(updates.chats) && updates.chats.length > 0) {
    const ch = updates.chats[0];
    channelId = `-100${ch.id.toString()}`;
  }
  if (!channelId) {
    throw new Error('चैनल बनाया गया लेकिन ID प्राप्त नहीं हो सकी। कृपया चैनल सूची रीफ़्रेश करें।');
  }

  setTargetStorageChat(channelId, title.trim());
  return {
    id: channelId,
    title: title.trim(),
    type: 'channel',
    canPost: true,
  };
}

async function resolvePeer(client: TelegramClient, chatId: string): Promise<Api.TypeInputPeer> {
  if (!chatId || chatId === 'me') {
    return client.getInputEntity('me');
  }
  // Ensure dialogs are warmed up if needed, or resolve numeric peer ID directly
  try {
    return await client.getInputEntity(chatId);
  } catch {
    await client.getDialogs({ limit: 50 });
    return client.getInputEntity(chatId);
  }
}

export async function uploadPartToTelegram(
  fileIdStr: string,
  partIndex: number,
  totalParts: number,
  isBig: boolean,
  chunk: Buffer,
): Promise<void> {
  const client = await getConnectedClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है। कृपया सेटिंग्स में Telegram कनेक्ट करें।');
  }
  const fileId = bigInt(fileIdStr);
  if (isBig) {
    await client.invoke(
      new Api.upload.SaveBigFilePart({
        fileId,
        filePart: partIndex,
        fileTotalParts: totalParts,
        bytes: chunk,
      }),
    );
  } else {
    await client.invoke(
      new Api.upload.SaveFilePart({
        fileId,
        filePart: partIndex,
        bytes: chunk,
      }),
    );
  }
}

export interface CommitUploadInput {
  fileId: string;
  totalParts: number;
  isBig: boolean;
  fileName: string;
  title: string;
  mimeType: string;
  durationSec: number;
  targetChatId?: string;
}

export async function commitUploadedFileToTelegram(
  input: CommitUploadInput,
): Promise<{ telegramChatId: string; telegramMessageId: number }> {
  const client = await getConnectedClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है।');
  }

  const chatId = (input.targetChatId || getConfig(CFG_TARGET_CHAT_ID) || 'me').trim();
  const peer = await resolvePeer(client, chatId);

  const inputFile = input.isBig
    ? new Api.InputFileBig({
        id: bigInt(input.fileId),
        parts: input.totalParts,
        name: input.fileName,
      })
    : new Api.InputFile({
        id: bigInt(input.fileId),
        parts: input.totalParts,
        name: input.fileName,
        md5Checksum: '',
      });

  const isVideo = input.mimeType.startsWith('video/') || /\.(mp4|mkv|webm|mov|avi)$/i.test(input.fileName);
  const attributes: Api.TypeDocumentAttribute[] = [
    new Api.DocumentAttributeFilename({ fileName: input.fileName }),
  ];

  if (isVideo) {
    attributes.unshift(
      new Api.DocumentAttributeVideo({
        duration: Math.max(0, Math.round(input.durationSec || 0)),
        w: 1280,
        h: 720,
        supportsStreaming: true,
      }),
    );
  }

  const sentMsg = await client.sendFile(peer, {
    file: inputFile,
    attributes,
    caption: input.title || input.fileName,
    forceDocument: !isVideo,
    supportsStreaming: isVideo,
  });

  return {
    telegramChatId: chatId,
    telegramMessageId: sentMsg.id,
  };
}

export interface SyncedTelegramFile {
  telegramChatId: string;
  telegramMessageId: number;
  title: string;
  originalName: string;
  fileType: 'video' | 'pdf' | 'audio' | 'document';
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  createdAt: number;
}

function classifyDocument(fileName: string, mimeType: string): 'video' | 'pdf' | 'audio' | 'document' {
  const lowerName = fileName.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  if (lowerMime.startsWith('video/') || /\.(mp4|mkv|webm|mov|avi|m4v)$/.test(lowerName)) {
    return 'video';
  }
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  if (lowerMime.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|wav|flac)$/.test(lowerName)) {
    return 'audio';
  }
  return 'document';
}

export async function fetchMessagesBatchFromTelegram(
  chatId: string,
  offsetId = 0,
  limit = 100,
): Promise<{ items: SyncedTelegramFile[]; nextOffsetId: number; hasMore: boolean }> {
  const client = await getConnectedClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है।');
  }
  const peer = await resolvePeer(client, chatId);
  const safeLimit = Math.min(Math.max(limit, 1), 100);
  const messages = await client.getMessages(peer, {
    limit: safeLimit,
    offsetId: offsetId > 0 ? offsetId : undefined,
  });

  const items: SyncedTelegramFile[] = [];
  let minId = offsetId;

  for (const msg of messages) {
    if (msg.id && (minId === 0 || msg.id < minId)) {
      minId = msg.id;
    }
    if (!msg.media || !(msg.media instanceof Api.MessageMediaDocument)) continue;
    const doc = msg.media.document;
    if (!doc || !(doc instanceof Api.Document)) continue;

    let fileName = '';
    let durationSec = 0;

    for (const attr of doc.attributes) {
      if (attr instanceof Api.DocumentAttributeFilename) {
        fileName = attr.fileName;
      } else if (attr instanceof Api.DocumentAttributeVideo) {
        durationSec = Math.round(attr.duration || 0);
      } else if (attr instanceof Api.DocumentAttributeAudio) {
        durationSec = Math.round(attr.duration || 0);
      }
    }

    const mimeType = doc.mimeType || 'application/octet-stream';
    if (!fileName) {
      const ext = mimeType.includes('pdf')
        ? '.pdf'
        : mimeType.startsWith('video/')
          ? '.mp4'
          : mimeType.startsWith('audio/')
            ? '.mp3'
            : '.bin';
      fileName = `telegram_${msg.id}${ext}`;
    }

    const fileType = classifyDocument(fileName, mimeType);
    const captionTitle = (msg.message || '').trim().split('\n')[0];
    const cleanTitle = captionTitle ? captionTitle.slice(0, 140) : fileName.replace(/\.[^.]+$/, '');

    items.push({
      telegramChatId: chatId,
      telegramMessageId: msg.id,
      title: cleanTitle,
      originalName: fileName,
      fileType,
      mimeType,
      sizeBytes: Number(doc.size),
      durationSec,
      createdAt: (msg.date || Math.floor(Date.now() / 1000)) * 1000,
    });
  }

  return {
    items,
    nextOffsetId: minId,
    hasMore: messages.length === safeLimit,
  };
}

export async function deleteTelegramMessage(chatId: string, messageId: number): Promise<void> {
  const client = await getConnectedClient();
  if (!client) return;
  try {
    const peer = await resolvePeer(client, chatId);
    await client.deleteMessages(peer, [messageId], { revoke: true });
  } catch (err) {
    console.warn('Telegram delete skipped:', err instanceof Error ? err.message : err);
  }
}

export async function streamTelegramMedia(
  req: Request,
  res: Response,
  fileRow: FileRow,
  forceDownload: boolean,
): Promise<void> {
  const client = await getConnectedClient();
  if (!client) {
    res.status(503).json({ error: 'Telegram कनेक्ट नहीं है। कृपया पहले Telegram जोड़ें।' });
    return;
  }

  const peer = await resolvePeer(client, fileRow.telegram_chat_id);
  const msgs = await client.getMessages(peer, { ids: [fileRow.telegram_message_id] });
  const msg = msgs[0];
  if (!msg || !msg.media || !(msg.media instanceof Api.MessageMediaDocument)) {
    res.status(404).json({ error: 'Telegram पर यह फाइल उपलब्ध नहीं है (शायद हटा दी गई है)।' });
    return;
  }

  const doc = msg.media.document;
  if (!doc || !(doc instanceof Api.Document)) {
    res.status(404).json({ error: 'Telegram दस्तावेज़ अमान्य है।' });
    return;
  }

  const totalSize = Number(doc.size) || fileRow.size_bytes;
  if (totalSize <= 0) {
    res.status(404).json({ error: 'फाइल का आकार 0 बाइट्स है।' });
    return;
  }

  const rangeHeader = req.headers.range;
  const safeFileName = encodeURIComponent(fileRow.original_name || 'file');
  const disposition = forceDownload
    ? `attachment; filename*=UTF-8''${safeFileName}`
    : `inline; filename*=UTF-8''${safeFileName}`;

  let start = 0;
  let end = totalSize - 1;
  let statusCode = 200;

  if (rangeHeader && !forceDownload) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    start = Number(match[1]);
    if (start >= totalSize) {
      res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
      return;
    }
    if (match[2]) {
      end = Math.min(Number(match[2]), totalSize - 1);
    } else {
      // Cap open-ended browser video range requests to 4 MB per slice for fast seeking
      end = Math.min(start + 4 * 1024 * 1024 - 1, totalSize - 1);
    }
    statusCode = 206;
  }

  const contentLength = end - start + 1;
  res.status(statusCode);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', fileRow.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', disposition);
  res.setHeader('Content-Length', String(contentLength));
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (statusCode === 206) {
    res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
  }

  const CHUNK_ALIGN = 4096;
  const REQUEST_SIZE = 524288; // 512 KB exact Telegram MTProto max chunk size
  const alignedStart = Math.floor(start / CHUNK_ALIGN) * CHUNK_ALIGN;
  let skipBytes = start - alignedStart;
  let remaining = contentLength;
  let aborted = false;

  res.on('close', () => {
    aborted = true;
  });

  try {
    const iter = client.iterDownload({
      file: msg.media,
      offset: bigInt(alignedStart),
      requestSize: REQUEST_SIZE,
      fileSize: bigInt(totalSize),
    });

    for await (const rawChunk of iter) {
      if (aborted || remaining <= 0) {
        break;
      }
      let slice: Buffer = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      if (skipBytes > 0) {
        if (skipBytes >= slice.length) {
          skipBytes -= slice.length;
          continue;
        }
        slice = slice.subarray(skipBytes);
        skipBytes = 0;
      }
      if (slice.length > remaining) {
        slice = slice.subarray(0, remaining);
      }
      if (slice.length > 0) {
        remaining -= slice.length;
        const canContinue = res.write(slice);
        if (!canContinue && !aborted) {
          await new Promise<void>((resolve) => res.once('drain', resolve));
        }
      }
      if (remaining <= 0) {
        break;
      }
    }

    if (!aborted) {
      res.end();
    }
  } catch (err) {
    console.error('Stream error:', err instanceof Error ? err.message : err);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Telegram से स्ट्रीम करने में समस्या आई।' });
    } else if (!aborted) {
      res.end();
    }
  }
}
