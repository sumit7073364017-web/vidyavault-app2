import bigInt from 'big-integer';
import { Api, TelegramClient, sessions } from 'telegram';
import type { FileItem, FileType, TelegramDialog, TelegramStatus } from '../types.ts';
import { deleteLocalConfig, getLocalConfig, setLocalConfig } from './authStore.ts';
import { getFileRecordById, insertFileRecord, insertSyncedFilesIgnoreDuplicates } from './vaultDb.ts';

const { StringSession } = sessions;

const CFG_MODE = 'tg_mode';
const CFG_BOT_TOKEN = 'tg_bot_token';
const CFG_BOT_USER = 'tg_bot_user';
const CFG_API_ID = 'tg_api_id';
const CFG_API_HASH = 'tg_api_hash';
const CFG_SESSION = 'tg_session';
const CFG_TARGET_CHAT_ID = 'tg_target_chat_id';
const CFG_TARGET_CHAT_TITLE = 'tg_target_chat_title';

let activeClient: TelegramClient | null = null;
let connectPromise: Promise<TelegramClient | null> | null = null;

interface BotUserInfo {
  id: number;
  first_name: string;
  username?: string;
}

interface BotChatInfo {
  id: number;
  title?: string;
  username?: string;
  type: string;
}

interface BotUploadDocument {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
  file_name?: string;
  mime_type?: string;
  duration?: number;
}

interface BotMessageResult {
  message_id: number;
  date: number;
  caption?: string;
  chat: BotChatInfo;
  document?: BotUploadDocument;
  video?: BotUploadDocument;
  audio?: BotUploadDocument;
  forward_from_chat?: BotChatInfo;
}

interface BotUpdateItem {
  update_id: number;
  channel_post?: BotMessageResult;
  edited_channel_post?: BotMessageResult;
  message?: BotMessageResult;
  my_chat_member?: {
    chat: BotChatInfo;
    new_chat_member?: { status: string };
  };
}

export function isBotModeConfigured(): boolean {
  return getLocalConfig(CFG_MODE) === 'bot' && Boolean(getLocalConfig(CFG_BOT_TOKEN));
}

function translateBotApiError(rawDesc: string): string {
  const lower = rawDesc.toLowerCase();
  if (lower.includes('unauthorized') || lower.includes('not found') && lower.includes('token')) {
    return 'Bot Token गलत या अमान्य है। कृपया @BotFather से मिला सही Token डालें।';
  }
  if (lower.includes('chat not found')) {
    return 'चैनल नहीं मिला। कृपया सही Channel ID (-100...) डालें और पक्का करें कि Bot चैनल में जुड़ा है।';
  }
  if (lower.includes('not enough rights') || lower.includes('need administrator rights') || lower.includes('chat_admin_required')) {
    return 'Bot के पास चैनल में पोस्ट करने का अधिकार नहीं है। कृपया Telegram चैनल की Settings > Administrators में जाकर अपने Bot को Admin बनाएँ।';
  }
  if (lower.includes('file is too big')) {
    return 'Telegram Bot API से एक बार में 20 MB से बड़ी फाइल सीधे डाउनलोड/स्ट्रीम नहीं हो सकती।';
  }
  if (lower.includes('request entity too large')) {
    return 'Telegram Bot से एक बार में अधिकतम 50 MB तक की फाइल अपलोड होती है।';
  }
  if (lower.includes('bot was kicked') || lower.includes('forbidden')) {
    return 'Bot को चैनल से हटा दिया गया है या अनुमति नहीं है। कृपया चैनल में Bot को फिर से Admin बनाएँ।';
  }
  return rawDesc || 'Telegram Bot API से संपर्क नहीं हो सका।';
}

async function callBotApi<T>(token: string, method: string, payload?: Record<string, unknown>): Promise<T> {
  const cleanToken = token.trim();
  const res = await fetch(`https://api.telegram.org/bot${cleanToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
  if (!json.ok || json.result === undefined) {
    throw new Error(translateBotApiError(json.description || `HTTP ${res.status}`));
  }
  return json.result;
}

function normalizeChannelIdInput(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('@')) return [trimmed];
  if (trimmed.startsWith('-100')) return [trimmed];
  if (/^\d{7,15}$/.test(trimmed)) {
    return [`-100${trimmed}`, trimmed];
  }
  return [trimmed];
}

export async function detectBotChannelsFromUpdates(
  botToken: string,
): Promise<Array<{ id: string; title: string; type: string }>> {
  const cleanToken = botToken.trim();
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(cleanToken)) {
    throw new Error('सही Bot Token दर्ज करें (जैसे 123456789:AAH...)।');
  }
  const updates = await callBotApi<BotUpdateItem[]>(cleanToken, 'getUpdates', {
    limit: 50,
    allowed_updates: ['channel_post', 'edited_channel_post', 'my_chat_member', 'message'],
  });

  const found = new Map<string, { id: string; title: string; type: string }>();
  const addChat = (chat?: BotChatInfo) => {
    if (!chat || !chat.id) return;
    if (chat.type === 'channel' || chat.type === 'supergroup' || chat.type === 'group') {
      const id = String(chat.id);
      if (!found.has(id)) {
        found.set(id, {
          id,
          title: chat.title || chat.username || id,
          type: chat.type,
        });
      }
    }
  };

  for (const u of updates) {
    addChat(u.channel_post?.chat);
    addChat(u.edited_channel_post?.chat);
    addChat(u.my_chat_member?.chat);
    addChat(u.message?.forward_from_chat);
    addChat(u.message?.chat);
  }
  return Array.from(found.values());
}

export async function connectBotTelegram(botToken: string, channelIdInput: string): Promise<TelegramStatus> {
  const cleanToken = botToken.trim();
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(cleanToken)) {
    throw new Error('सही Telegram Bot Token डालें (जो @BotFather से मिला हो)।');
  }

  const candidates = normalizeChannelIdInput(channelIdInput);
  if (candidates.length === 0) {
    throw new Error('अपना Telegram Channel ID (जैसे -1005865308874) या @username डालें।');
  }

  const botUser = await callBotApi<BotUserInfo>(cleanToken, 'getMe');

  let chatInfo: BotChatInfo | null = null;
  let lastChatErr: Error | null = null;
  for (const candidate of candidates) {
    try {
      chatInfo = await callBotApi<BotChatInfo>(cleanToken, 'getChat', { chat_id: candidate });
      break;
    } catch (err) {
      lastChatErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  if (!chatInfo) {
    throw lastChatErr || new Error('चैनल सत्यापित नहीं हो सका।');
  }

  if (chatInfo.type === 'channel' || chatInfo.type === 'supergroup') {
    try {
      const member = await callBotApi<{ status: string }>(cleanToken, 'getChatMember', {
        chat_id: chatInfo.id,
        user_id: botUser.id,
      });
      if (member.status !== 'administrator' && member.status !== 'creator') {
        throw new Error(
          `कृपया Telegram में "${chatInfo.title || chatInfo.id}" चैनल खोलकर @${botUser.username || botUser.first_name} को Admin बनाएँ।`,
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Admin')) {
        throw err;
      }
      // If getChatMember is restricted in some group types, allow proceeding if getChat succeeded
    }
  }

  const resolvedChatId = String(chatInfo.id);
  const resolvedTitle = chatInfo.title || (chatInfo.username ? `@${chatInfo.username}` : resolvedChatId);

  setLocalConfig(CFG_MODE, 'bot');
  setLocalConfig(CFG_BOT_TOKEN, cleanToken);
  setLocalConfig(CFG_BOT_USER, JSON.stringify(botUser));
  setLocalConfig(CFG_TARGET_CHAT_ID, resolvedChatId);
  setLocalConfig(CFG_TARGET_CHAT_TITLE, resolvedTitle);

  return {
    connected: true,
    configured: true,
    mode: 'bot',
    botUsername: botUser.username || '',
    user: {
      id: String(botUser.id),
      firstName: botUser.first_name || 'Telegram Bot',
      lastName: '',
      username: botUser.username || '',
      phone: 'Bot Token (बिना OTP)',
    },
    targetChatId: resolvedChatId,
    targetChatTitle: resolvedTitle,
  };
}

export async function switchBotChannel(channelIdInput: string): Promise<TelegramStatus> {
  const token = getLocalConfig(CFG_BOT_TOKEN);
  if (!token) throw new Error('Bot Token जुड़ा नहीं है।');
  return connectBotTelegram(token, channelIdInput);
}

interface PendingLogin {
  client: TelegramClient;
  apiId: number;
  apiHash: string;
  phoneNumber: string;
  phoneCodeHash: string;
}

let pendingLogin: PendingLogin | null = null;

function createClientInstance(sessionStr: string, apiId: number, apiHash: string): TelegramClient {
  return new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
    connectionRetries: 2,
    retryDelay: 1000,
    timeout: 15,
    deviceModel: 'VidyaVault Web',
    systemVersion: 'Browser',
    appVersion: '1.0',
    langCode: 'en',
    systemLangCode: 'en',
    useWSS: typeof window !== 'undefined' ? window.location.protocol === 'https:' : true,
  });
}

function formatTelegramError(err: unknown): string {
  if (typeof Event !== 'undefined' && err instanceof Event) {
    return 'Telegram सर्वर से WebSocket कनेक्शन नहीं हो सका। कृपया इंटरनेट जाँचें (या नेटवर्क पर Telegram ब्लॉक हो तो VPN/दूसरा नेटवर्क आज़माएँ)।';
  }
  const rpcCode = (err as { errorMessage?: string })?.errorMessage || '';
  const rawMsg = rpcCode || (err instanceof Error ? err.message : String(err || ''));

  if (rawMsg.includes('API_ID_INVALID')) {
    return 'API ID या API Hash गलत है। कृपया my.telegram.org से सही मान कॉपी करें।';
  }
  if (rawMsg.includes('API_ID_PUBLISHED_FLOOD')) {
    return 'यह API ID अस्थायी रूप से ब्लॉक है। कृपया अपनी निजी API ID इस्तेमाल करें।';
  }
  if (rawMsg.includes('PHONE_NUMBER_INVALID')) {
    return 'फ़ोन नंबर गलत है। देश कोड के साथ सही नंबर लिखें (जैसे +919876543210)।';
  }
  if (rawMsg.includes('PHONE_NUMBER_BANNED')) {
    return 'यह फ़ोन नंबर Telegram पर प्रतिबंधित (Banned) है।';
  }
  if (rawMsg.includes('PHONE_NUMBER_FLOOD') || rawMsg.includes('FLOOD_WAIT')) {
    return 'बहुत बार कोशिश करने से Telegram ने अस्थायी रोक (Flood Wait) लगाई है। कृपया थोड़ी देर बाद प्रयास करें।';
  }
  if (rawMsg.includes('PHONE_CODE_INVALID')) {
    return 'डाला गया OTP कोड गलत है। कृपया Telegram ऐप में आया सही कोड डालें।';
  }
  if (rawMsg.includes('PHONE_CODE_EXPIRED')) {
    return 'OTP कोड की समय-सीमा समाप्त हो गई है। कृपया पीछे जाकर नया कोड भेजें।';
  }
  if (rawMsg.includes('PASSWORD_HASH_INVALID')) {
    return '2FA क्लाउड पासवर्ड गलत है।';
  }
  if (
    rawMsg.includes('WebSocket') ||
    rawMsg.includes('Timeout') ||
    rawMsg.includes('offline') ||
    rawMsg.includes('not connected')
  ) {
    return 'Telegram सर्वर से कनेक्शन नहीं जुड़ सका। कृपया इंटरनेट जाँचें (यदि नेटवर्क पर Telegram ब्लॉक है, तो VPN या दूसरा नेटवर्क आज़माएँ)।';
  }
  return rawMsg || 'Telegram से संपर्क करने में समस्या आई।';
}

function formatUser(me: Api.User): NonNullable<TelegramStatus['user']> {
  return {
    id: String(me.id),
    firstName: me.firstName || '',
    lastName: me.lastName || '',
    username: me.username || '',
    phone: me.phone || '',
  };
}

export async function getConnectedBrowserClient(): Promise<TelegramClient | null> {
  if (activeClient && activeClient.connected) {
    return activeClient;
  }
  if (connectPromise) {
    return connectPromise;
  }

  const savedSession = getLocalConfig(CFG_SESSION);
  const savedApiId = Number(getLocalConfig(CFG_API_ID) || '0');
  const savedApiHash = getLocalConfig(CFG_API_HASH) || '';

  if (!savedSession || !savedApiId || !savedApiHash) {
    return null;
  }

  connectPromise = (async () => {
    try {
      const client = createClientInstance(savedSession, savedApiId, savedApiHash);
      const connected = await client.connect();
      if (!connected) {
        await client.disconnect();
        return null;
      }
      const authorized = await client.isUserAuthorized();
      if (!authorized) {
        await client.disconnect();
        return null;
      }
      activeClient = client;
      return client;
    } catch (err) {
      console.error('Browser Telegram auto-connect failed:', err);
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export async function getBrowserTelegramStatus(): Promise<TelegramStatus> {
  const targetChatId = getLocalConfig(CFG_TARGET_CHAT_ID) || 'me';
  const targetChatTitle = getLocalConfig(CFG_TARGET_CHAT_TITLE) || 'Saved Messages (मेरा प्राइवेट क्लाउड)';

  if (isBotModeConfigured()) {
    const rawBot = getLocalConfig(CFG_BOT_USER);
    let botInfo: BotUserInfo | null = null;
    try {
      botInfo = rawBot ? (JSON.parse(rawBot) as BotUserInfo) : null;
    } catch {
      botInfo = null;
    }
    return {
      connected: true,
      configured: true,
      mode: 'bot',
      botUsername: botInfo?.username || '',
      user: {
        id: String(botInfo?.id || 'bot'),
        firstName: botInfo?.first_name || 'Telegram Bot',
        lastName: '',
        username: botInfo?.username || '',
        phone: 'Bot Token (बिना OTP)',
      },
      targetChatId,
      targetChatTitle,
    };
  }

  const savedSession = getLocalConfig(CFG_SESSION);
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
    const client = await getConnectedBrowserClient();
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
      error: formatTelegramError(err),
    };
  }
}

export async function startBrowserTelegramLogin(
  apiId: number,
  apiHash: string,
  phoneNumber: string,
): Promise<{ phoneCodeHash: string; isCodeViaApp: boolean }> {
  const cleanHash = apiHash.trim();
  if (!Number.isInteger(apiId) || apiId <= 0) {
    throw new Error('सही Telegram API ID (केवल संख्या) दर्ज करें।');
  }
  if (!/^[a-fA-F0-9]{16,64}$/.test(cleanHash)) {
    throw new Error('सही Telegram API Hash दर्ज करें (32 अक्षरों का कोड)।');
  }

  let cleanPhone = phoneNumber.replace(/[\s()-]+/g, '');
  if (/^[6-9]\d{9}$/.test(cleanPhone)) {
    cleanPhone = `+91${cleanPhone}`;
  } else if (/^91[6-9]\d{9}$/.test(cleanPhone)) {
    cleanPhone = `+${cleanPhone}`;
  }
  if (!/^\+[0-9]{8,16}$/.test(cleanPhone)) {
    throw new Error('देश कोड के साथ पूरा फ़ोन नंबर लिखें (जैसे +919876543210)।');
  }

  if (pendingLogin) {
    try {
      await pendingLogin.client.disconnect();
    } catch {
      // ignore
    }
    pendingLogin = null;
  }

  const client = createClientInstance('', apiId, cleanHash);
  let lastUnderlyingErr: unknown = null;
  client.onError = async (err: Error) => {
    lastUnderlyingErr = err;
  };

  try {
    const connected = await Promise.race([
      client.connect(),
      new Promise<boolean>((_, reject) =>
        setTimeout(
          () => reject(new Error('Telegram सर्वर से जुड़ने में समय समाप्त हो गया। कृपया इंटरनेट जाँचें।')),
          20000,
        ),
      ),
    ]);

    if (!connected) {
      throw lastUnderlyingErr || new Error('Telegram WebSocket कनेक्शन विफल रहा।');
    }

    const res = await Promise.race([
      client.sendCode({ apiId, apiHash: cleanHash }, cleanPhone),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('OTP भेजने का समय समाप्त हो गया। कृपया दोबारा प्रयास करें।')), 25000),
      ),
    ]);

    pendingLogin = {
      client,
      apiId,
      apiHash: cleanHash,
      phoneNumber: cleanPhone,
      phoneCodeHash: res.phoneCodeHash,
    };
    return {
      phoneCodeHash: res.phoneCodeHash,
      isCodeViaApp: res.isCodeViaApp,
    };
  } catch (err) {
    try {
      await client.disconnect();
    } catch {
      // ignore
    }
    throw new Error(formatTelegramError(err));
  }
}

async function finalizeBrowserSession(
  client: TelegramClient,
  apiId: number,
  apiHash: string,
): Promise<NonNullable<TelegramStatus['user']>> {
  const rawSession = client.session.save() as unknown;
  const sessionStr = typeof rawSession === 'string' ? rawSession : '';
  setLocalConfig(CFG_API_ID, String(apiId));
  setLocalConfig(CFG_API_HASH, apiHash);
  setLocalConfig(CFG_SESSION, sessionStr);
  if (!getLocalConfig(CFG_TARGET_CHAT_ID)) {
    setLocalConfig(CFG_TARGET_CHAT_ID, 'me');
    setLocalConfig(CFG_TARGET_CHAT_TITLE, 'Saved Messages (मेरा प्राइवेट क्लाउड)');
  }
  activeClient = client;
  pendingLogin = null;
  const me = await client.getMe();
  if (!(me instanceof Api.User)) {
    throw new Error('Telegram प्रोफाइल पढ़ने में त्रुटि हुई।');
  }
  return formatUser(me);
}

export async function verifyBrowserTelegramOtp(
  code: string,
): Promise<{ needs2FA: boolean; user?: TelegramStatus['user'] }> {
  if (!pendingLogin) {
    throw new Error('पहले फ़ोन नंबर और API विवरण भेजें।');
  }
  const { client, apiId, apiHash, phoneNumber, phoneCodeHash } = pendingLogin;
  try {
    await client.invoke(
      new Api.auth.SignIn({
        phoneNumber,
        phoneCodeHash,
        phoneCode: code.trim(),
      }),
    );
    const user = await finalizeBrowserSession(client, apiId, apiHash);
    return { needs2FA: false, user };
  } catch (err: unknown) {
    const rpcMsg = (err as { errorMessage?: string })?.errorMessage || '';
    const message = rpcMsg || (err instanceof Error ? err.message : String(err));
    if (message.includes('SESSION_PASSWORD_NEEDED')) {
      return { needs2FA: true };
    }
    throw new Error(formatTelegramError(err));
  }
}

export async function verifyBrowserTelegram2FA(password: string): Promise<TelegramStatus['user']> {
  if (!pendingLogin) {
    throw new Error('2FA के लिए सक्रिय लॉगिन सत्र नहीं मिला। कृपया दोबारा कोड भेजें।');
  }
  const { client, apiId, apiHash } = pendingLogin;
  try {
    await client.signInWithPassword(
      { apiId, apiHash },
      {
        password: async () => password,
        onError: (err) => {
          throw err;
        },
      },
    );
    return await finalizeBrowserSession(client, apiId, apiHash);
  } catch (err) {
    throw new Error(formatTelegramError(err));
  }
}

export async function disconnectBrowserTelegram(): Promise<void> {
  if (activeClient) {
    try {
      await activeClient.disconnect();
    } catch {
      // ignore
    }
    activeClient = null;
  }
  deleteLocalConfig(CFG_MODE);
  deleteLocalConfig(CFG_BOT_TOKEN);
  deleteLocalConfig(CFG_BOT_USER);
  deleteLocalConfig(CFG_SESSION);
  deleteLocalConfig(CFG_API_ID);
  deleteLocalConfig(CFG_API_HASH);
  deleteLocalConfig(CFG_TARGET_CHAT_ID);
  deleteLocalConfig(CFG_TARGET_CHAT_TITLE);
}

export async function listBrowserTelegramDialogs(): Promise<TelegramDialog[]> {
  if (isBotModeConfigured()) {
    const targetId = getLocalConfig(CFG_TARGET_CHAT_ID) || '';
    const targetTitle = getLocalConfig(CFG_TARGET_CHAT_TITLE) || targetId;
    return targetId
      ? [
          {
            id: targetId,
            title: targetTitle,
            type: 'channel',
            canPost: true,
          },
        ]
      : [];
  }
  const client = await getConnectedBrowserClient();
  if (!client) throw new Error('Telegram जुड़ा नहीं है।');
  const dialogs = await client.getDialogs({ limit: 60 });
  const results: TelegramDialog[] = [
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

export function setBrowserTargetChat(chatId: string, chatTitle: string): void {
  setLocalConfig(CFG_TARGET_CHAT_ID, chatId);
  setLocalConfig(CFG_TARGET_CHAT_TITLE, chatTitle);
}

export async function createBrowserPrivateChannel(title: string, about: string): Promise<TelegramDialog> {
  const client = await getConnectedBrowserClient();
  if (!client) throw new Error('Telegram जुड़ा नहीं है।');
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
  setBrowserTargetChat(channelId, title.trim());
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
  try {
    return await client.getInputEntity(chatId);
  } catch {
    await client.getDialogs({ limit: 50 });
    return client.getInputEntity(chatId);
  }
}

export async function uploadPartFromBrowser(
  fileIdStr: string,
  partIndex: number,
  totalParts: number,
  isBig: boolean,
  chunkBuffer: ArrayBuffer,
): Promise<void> {
  const client = await getConnectedBrowserClient();
  if (!client) {
    throw new Error('Telegram जुड़ा नहीं है। कृपया सेटिंग्स में Telegram कनेक्ट करें।');
  }
  const fileId = bigInt(fileIdStr);
  const bytes = Buffer.from(chunkBuffer);
  if (isBig) {
    await client.invoke(
      new Api.upload.SaveBigFilePart({
        fileId,
        filePart: partIndex,
        fileTotalParts: totalParts,
        bytes,
      }),
    );
  } else {
    await client.invoke(
      new Api.upload.SaveFilePart({
        fileId,
        filePart: partIndex,
        bytes,
      }),
    );
  }
}

export async function commitUploadFromBrowser(input: {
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
}): Promise<FileItem> {
  const client = await getConnectedBrowserClient();
  if (!client) throw new Error('Telegram जुड़ा नहीं है।');

  const chatId = (input.targetChatId || getLocalConfig(CFG_TARGET_CHAT_ID) || 'me').trim();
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

  const lowerName = input.fileName.toLowerCase();
  const isVideo = input.mimeType.startsWith('video/') || /\.(mp4|mkv|webm|mov|avi|m4v)$/.test(lowerName);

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

  const fileType: FileType = isVideo
    ? 'video'
    : input.mimeType === 'application/pdf' || lowerName.endsWith('.pdf')
      ? 'pdf'
      : input.mimeType.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|wav)$/.test(lowerName)
        ? 'audio'
        : 'document';

  return insertFileRecord({
    batchId: input.batchId,
    folderId: input.folderId,
    title: input.title || input.fileName,
    originalName: input.fileName,
    fileType,
    mimeType: input.mimeType,
    sizeBytes: input.fileSize,
    durationSec: input.durationSec,
    telegramChatId: chatId,
    telegramMessageId: sentMsg.id,
    notes: input.notes,
  });
}

function classifyDocument(fileName: string, mimeType: string): FileType {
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

export async function uploadFileViaBot(input: {
  file: File;
  title: string;
  durationSec: number;
  targetChatId: string;
  batchId: number | null;
  folderId: number | null;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<FileItem> {
  const token = getLocalConfig(CFG_BOT_TOKEN);
  if (!token) throw new Error('Telegram Bot जुड़ा नहीं है। कृपया सेटिंग्स में Bot Token डालें।');

  const maxBotUpload = 50 * 1024 * 1024;
  if (input.file.size > maxBotUpload) {
    throw new Error(
      `Telegram Bot API से एक बार में अधिकतम 50 MB तक की फाइल अपलोड होती है (यह फाइल ${(
        input.file.size /
        (1024 * 1024)
      ).toFixed(1)} MB की है)।`,
    );
  }

  const chatId = (input.targetChatId && input.targetChatId !== 'me'
    ? input.targetChatId
    : getLocalConfig(CFG_TARGET_CHAT_ID) || ''
  ).trim();
  if (!chatId) {
    throw new Error('चैनल ID सेट नहीं है। कृपया सेटिंग्स में अपना Telegram Channel ID जोड़ें।');
  }

  const lowerName = input.file.name.toLowerCase();
  const isVideo = input.file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/.test(lowerName);
  const isAudio = input.file.type.startsWith('audio/') || /\.(mp3|m4a|aac|ogg|wav)$/.test(lowerName);
  const isPdf = input.file.type === 'application/pdf' || lowerName.endsWith('.pdf');

  const method = isVideo ? 'sendVideo' : isAudio ? 'sendAudio' : 'sendDocument';
  const fieldName = isVideo ? 'video' : isAudio ? 'audio' : 'document';

  const form = new FormData();
  form.append('chat_id', chatId);
  form.append(fieldName, input.file, input.file.name);
  if (input.title || input.file.name) {
    form.append('caption', (input.title || input.file.name).slice(0, 1000));
  }
  if (isVideo) {
    form.append('supports_streaming', 'true');
    if (input.durationSec > 0) {
      form.append('duration', String(Math.round(input.durationSec)));
    }
  } else if (isAudio && input.durationSec > 0) {
    form.append('duration', String(Math.round(input.durationSec)));
  }

  const result = await new Promise<BotMessageResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `https://api.telegram.org/bot${token.trim()}/${method}`, true);

    if (input.signal) {
      if (input.signal.aborted) {
        reject(new Error('अपलोड रद्द किया गया'));
        return;
      }
      input.signal.addEventListener(
        'abort',
        () => {
          xhr.abort();
          reject(new Error('अपलोड रद्द किया गया'));
        },
        { once: true },
      );
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && input.onProgress) {
        input.onProgress(ev.loaded, ev.total);
      }
    };

    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText) as {
          ok: boolean;
          result?: BotMessageResult;
          description?: string;
        };
        if (!json.ok || !json.result) {
          reject(new Error(translateBotApiError(json.description || `HTTP ${xhr.status}`)));
          return;
        }
        resolve(json.result);
      } catch {
        reject(new Error(`अपलोड प्रतिक्रिया अमान्य (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error('नेटवर्क त्रुटि: Telegram सर्वर तक अपलोड नहीं पहुँच सका।'));
    xhr.send(form);
  });

  const mediaDoc = result.video || result.audio || result.document;
  const telegramFileId = mediaDoc?.file_id || '';
  const fileType: FileType = isVideo ? 'video' : isPdf ? 'pdf' : isAudio ? 'audio' : 'document';

  return insertFileRecord({
    batchId: input.batchId,
    folderId: input.folderId,
    title: input.title || input.file.name,
    originalName: input.file.name,
    fileType,
    mimeType: input.file.type || mediaDoc?.mime_type || 'application/octet-stream',
    sizeBytes: input.file.size,
    durationSec: input.durationSec || mediaDoc?.duration || 0,
    telegramChatId: chatId,
    telegramMessageId: result.message_id,
    telegramFileId,
  });
}

export async function getBotFileDirectUrl(fileRow: FileItem): Promise<string> {
  const token = getLocalConfig(CFG_BOT_TOKEN);
  if (!token) {
    throw new Error('Telegram Bot जुड़ा नहीं है।');
  }
  if (!fileRow.telegram_file_id) {
    throw new Error('इस फाइल के लिए Bot File ID उपलब्ध नहीं है।');
  }
  const res = await callBotApi<{ file_id: string; file_path?: string; file_size?: number }>(token, 'getFile', {
    file_id: fileRow.telegram_file_id,
  });
  if (!res.file_path) {
    throw new Error('Telegram ने इस फाइल का डाउनलोड पथ उपलब्ध नहीं कराया।');
  }
  return `https://api.telegram.org/file/bot${token.trim()}/${res.file_path}`;
}

export async function syncBrowserBotUpdates(input: {
  chatId: string;
  batchId: number | null;
  folderId: number | null;
}): Promise<{
  importedCount: number;
  skippedCount: number;
  scannedCount: number;
  nextOffsetId: number;
  hasMore: boolean;
}> {
  const token = getLocalConfig(CFG_BOT_TOKEN);
  if (!token) throw new Error('Telegram Bot जुड़ा नहीं है।');

  const targetChatId = (input.chatId || getLocalConfig(CFG_TARGET_CHAT_ID) || '').trim();
  const updates = await callBotApi<BotUpdateItem[]>(token, 'getUpdates', {
    limit: 100,
    allowed_updates: ['channel_post', 'edited_channel_post', 'message'],
  });

  const parsed: Array<{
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
  }> = [];

  for (const u of updates) {
    const msg = u.channel_post || u.edited_channel_post || u.message;
    if (!msg) continue;
    const msgChatId = String(msg.chat?.id || '');
    if (targetChatId && msgChatId !== targetChatId) continue;

    const mediaDoc = msg.video || msg.document || msg.audio;
    if (!mediaDoc || !mediaDoc.file_id) continue;

    const mimeType =
      mediaDoc.mime_type ||
      (msg.video ? 'video/mp4' : msg.audio ? 'audio/mpeg' : 'application/octet-stream');
    const fileName =
      mediaDoc.file_name ||
      `telegram_${msg.message_id}${msg.video ? '.mp4' : mimeType.includes('pdf') ? '.pdf' : '.bin'}`;
    const fileType = classifyDocument(fileName, mimeType);
    const captionTitle = (msg.caption || '').trim().split('\n')[0];
    const cleanTitle = captionTitle ? captionTitle.slice(0, 140) : fileName.replace(/\.[^.]+$/, '');

    parsed.push({
      batchId: input.batchId,
      folderId: input.folderId,
      title: cleanTitle,
      originalName: fileName,
      fileType,
      mimeType,
      sizeBytes: Number(mediaDoc.file_size || 0),
      durationSec: Math.round(mediaDoc.duration || 0),
      telegramChatId: msgChatId,
      telegramMessageId: msg.message_id,
      telegramFileId: mediaDoc.file_id,
      createdAt: (msg.date || Math.floor(Date.now() / 1000)) * 1000,
    });
  }

  const { importedCount, skippedCount } = await insertSyncedFilesIgnoreDuplicates(parsed);
  return {
    importedCount,
    skippedCount,
    scannedCount: parsed.length,
    nextOffsetId: 0,
    hasMore: false,
  };
}

export async function syncBrowserTelegramBatch(input: {
  chatId: string;
  batchId: number | null;
  folderId: number | null;
  offsetId: number;
  limit?: number;
}): Promise<{
  importedCount: number;
  skippedCount: number;
  scannedCount: number;
  nextOffsetId: number;
  hasMore: boolean;
}> {
  if (isBotModeConfigured()) {
    return syncBrowserBotUpdates({
      chatId: input.chatId,
      batchId: input.batchId,
      folderId: input.folderId,
    });
  }
  const client = await getConnectedBrowserClient();
  if (!client) throw new Error('Telegram जुड़ा नहीं है।');

  const peer = await resolvePeer(client, input.chatId);
  const safeLimit = Math.min(Math.max(input.limit || 100, 10), 100);
  const messages = await client.getMessages(peer, {
    limit: safeLimit,
    offsetId: input.offsetId > 0 ? input.offsetId : undefined,
  });

  const parsed: Array<{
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
    createdAt: number;
  }> = [];

  let minId = input.offsetId;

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

    parsed.push({
      batchId: input.batchId,
      folderId: input.folderId,
      title: cleanTitle,
      originalName: fileName,
      fileType,
      mimeType,
      sizeBytes: Number(doc.size),
      durationSec,
      telegramChatId: input.chatId,
      telegramMessageId: msg.id,
      createdAt: (msg.date || Math.floor(Date.now() / 1000)) * 1000,
    });
  }

  const { importedCount, skippedCount } = await insertSyncedFilesIgnoreDuplicates(parsed);

  return {
    importedCount,
    skippedCount,
    scannedCount: parsed.length,
    nextOffsetId: minId,
    hasMore: messages.length === safeLimit,
  };
}

export async function deleteBrowserTelegramMessage(chatId: string, messageId: number): Promise<void> {
  if (isBotModeConfigured()) {
    const token = getLocalConfig(CFG_BOT_TOKEN);
    if (!token) return;
    try {
      await callBotApi<boolean>(token, 'deleteMessage', {
        chat_id: chatId,
        message_id: messageId,
      });
    } catch (err) {
      console.warn('Telegram bot delete skipped:', err);
    }
    return;
  }
  const client = await getConnectedBrowserClient();
  if (!client) return;
  try {
    const peer = await resolvePeer(client, chatId);
    await client.deleteMessages(peer, [messageId], { revoke: true });
  } catch (err) {
    console.warn('Telegram delete skipped:', err);
  }
}

export async function downloadFileToBlobUrl(
  fileRow: FileItem,
  onProgress?: (loaded: number, total: number) => void,
): Promise<string> {
  const client = await getConnectedBrowserClient();
  if (!client) throw new Error('Telegram जुड़ा नहीं है।');
  const peer = await resolvePeer(client, fileRow.telegram_chat_id);
  const msgs = await client.getMessages(peer, { ids: [fileRow.telegram_message_id] });
  const msg = msgs[0];
  if (!msg || !msg.media || !(msg.media instanceof Api.MessageMediaDocument)) {
    throw new Error('Telegram पर यह फाइल उपलब्ध नहीं है।');
  }
  const doc = msg.media.document;
  if (!doc || !(doc instanceof Api.Document)) {
    throw new Error('दस्तावेज़ अमान्य है।');
  }
  const totalSize = Number(doc.size) || fileRow.size_bytes;
  const parts: Uint8Array[] = [];
  let loaded = 0;

  for await (const rawChunk of client.iterDownload({
    file: msg.media,
    requestSize: 524288,
    fileSize: bigInt(totalSize),
  })) {
    const u8 = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
    parts.push(u8);
    loaded += u8.byteLength;
    if (onProgress) onProgress(loaded, totalSize);
  }
  const blobParts: BlobPart[] = parts.map((p) => {
    const copy = new Uint8Array(p.byteLength);
    copy.set(p);
    return copy;
  });
  const blob = new Blob(blobParts, { type: fileRow.mime_type || 'application/octet-stream' });
  return URL.createObjectURL(blob);
}

let swBridgeInitialized = false;

export function initTelegramServiceWorkerBridge(): void {
  if (swBridgeInitialized || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  swBridgeInitialized = true;

  navigator.serviceWorker.addEventListener('message', async (event) => {
    const data = event.data;
    if (!data || data.type !== 'TG_STREAM_REQUEST') return;
    const port = event.ports?.[0];
    if (!port) return;

    const fileId = Number(data.fileId);
    const rangeHeader = typeof data.rangeHeader === 'string' ? data.rangeHeader : '';
    const forceDownload = Boolean(data.forceDownload);

    let aborted = false;
    port.onmessage = (m) => {
      if (m.data?.type === 'abort') {
        aborted = true;
      }
    };

    try {
      const fileRow = await getFileRecordById(fileId);
      if (!fileRow) {
        port.postMessage({ type: 'error', status: 404, message: 'फाइल नहीं मिली।' });
        return;
      }

      const client = await getConnectedBrowserClient();
      if (!client) {
        port.postMessage({ type: 'error', status: 503, message: 'Telegram जुड़ा नहीं है।' });
        return;
      }

      const peer = await resolvePeer(client, fileRow.telegram_chat_id);
      const msgs = await client.getMessages(peer, { ids: [fileRow.telegram_message_id] });
      const msg = msgs[0];
      if (!msg || !msg.media || !(msg.media instanceof Api.MessageMediaDocument)) {
        port.postMessage({ type: 'error', status: 404, message: 'Telegram पर यह फाइल नहीं मिली।' });
        return;
      }
      const doc = msg.media.document;
      if (!doc || !(doc instanceof Api.Document)) {
        port.postMessage({ type: 'error', status: 404, message: 'अमान्य दस्तावेज़।' });
        return;
      }

      const totalSize = Number(doc.size) || fileRow.size_bytes;
      let start = 0;
      let end = totalSize - 1;
      let status = 200;

      if (rangeHeader && !forceDownload) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
        if (!match) {
          port.postMessage({ type: 'error', status: 416, message: 'Invalid Range' });
          return;
        }
        start = Number(match[1]);
        if (start >= totalSize) {
          port.postMessage({ type: 'error', status: 416, message: 'Range Not Satisfiable' });
          return;
        }
        if (match[2]) {
          end = Math.min(Number(match[2]), totalSize - 1);
        } else {
          end = Math.min(start + 4 * 1024 * 1024 - 1, totalSize - 1);
        }
        status = 206;
      }

      const contentLength = end - start + 1;
      const safeFileName = encodeURIComponent(fileRow.original_name || 'file');
      const headers: Record<string, string> = {
        'Accept-Ranges': 'bytes',
        'Content-Type': fileRow.mime_type || 'application/octet-stream',
        'Content-Disposition': forceDownload
          ? `attachment; filename*=UTF-8''${safeFileName}`
          : `inline; filename*=UTF-8''${safeFileName}`,
        'Content-Length': String(contentLength),
      };
      if (status === 206) {
        headers['Content-Range'] = `bytes ${start}-${end}/${totalSize}`;
      }

      port.postMessage({ type: 'meta', status, headers });

      const CHUNK_ALIGN = 4096;
      const REQUEST_SIZE = 524288;
      const alignedStart = Math.floor(start / CHUNK_ALIGN) * CHUNK_ALIGN;
      let skipBytes = start - alignedStart;
      let remaining = contentLength;

      const iter = client.iterDownload({
        file: msg.media,
        offset: bigInt(alignedStart),
        requestSize: REQUEST_SIZE,
        fileSize: bigInt(totalSize),
      });

      for await (const rawChunk of iter) {
        if (aborted || remaining <= 0) break;
        let slice = rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk);
        if (skipBytes > 0) {
          if (skipBytes >= slice.byteLength) {
            skipBytes -= slice.byteLength;
            continue;
          }
          slice = slice.subarray(skipBytes);
          skipBytes = 0;
        }
        if (slice.byteLength > remaining) {
          slice = slice.subarray(0, remaining);
        }
        if (slice.byteLength > 0) {
          remaining -= slice.byteLength;
          const copy = new Uint8Array(slice.byteLength);
          copy.set(slice);
          port.postMessage({ type: 'chunk', data: copy.buffer }, [copy.buffer]);
        }
        if (remaining <= 0) break;
      }

      if (!aborted) {
        port.postMessage({ type: 'end' });
      }
    } catch (err) {
      port.postMessage({
        type: 'error',
        status: 502,
        message: err instanceof Error ? err.message : 'Telegram स्ट्रीम त्रुटि',
      });
    }
  });
}
