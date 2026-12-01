import React, { useEffect, useState } from 'react';
import { X, RefreshCw, Plus, CheckCircle2, AlertCircle, Send, LogOut, FolderSync } from 'lucide-react';
import { api } from '../api/client.ts';
import type { Batch, Folder, TelegramDialog, TelegramStatus } from '../types.ts';

interface TelegramSetupModalProps {
  open: boolean;
  status: TelegramStatus;
  batches: Batch[];
  activeBatchId: number | null;
  activeFolderId: number | null;
  folders: Folder[];
  initialTab?: 'connect' | 'sync';
  onClose: () => void;
  onStatusChange: () => Promise<void>;
  onSyncedFiles: () => Promise<void>;
}

export const TelegramSetupModal: React.FC<TelegramSetupModalProps> = ({
  open,
  status,
  batches,
  activeBatchId,
  activeFolderId,
  folders,
  initialTab = 'connect',
  onClose,
  onStatusChange,
  onSyncedFiles,
}) => {
  const [tab, setTab] = useState<'connect' | 'sync'>(initialTab);

  // Bot Token Login Flow (Zero OTP)
  const [botToken, setBotToken] = useState('');
  const [channelId, setChannelId] = useState('');
  const [detectedChannels, setDetectedChannels] = useState<Array<{ id: string; title: string; type: string }>>([]);
  const [detectingChannels, setDetectingChannels] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  // Storage Destination & Channel Switch
  const [chats, setChats] = useState<TelegramDialog[]>([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [newChannelIdInput, setNewChannelIdInput] = useState('');
  const [newChannelName, setNewChannelName] = useState('');
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [channelMsg, setChannelMsg] = useState('');

  // Channel Sync Flow
  const [syncChatId, setSyncChatId] = useState('');
  const [syncBatchId, setSyncBatchId] = useState<string>(activeBatchId ? String(activeBatchId) : '');
  const [syncFolderId, setSyncFolderId] = useState<string>(activeFolderId ? String(activeFolderId) : '');
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncLog, setSyncLog] = useState('');

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setSyncBatchId(activeBatchId ? String(activeBatchId) : '');
      setSyncFolderId(activeFolderId ? String(activeFolderId) : '');
      setAuthError('');
      if (status.connected) {
        setSyncChatId(status.targetChatId || 'me');
        loadChats();
      }
    }
  }, [open, initialTab, status.connected, status.targetChatId, activeBatchId, activeFolderId]);

  if (!open) return null;

  const isBotMode = status.mode === 'bot' || api.isBotMode();

  const loadChats = async () => {
    setLoadingChats(true);
    try {
      const res = await api.listTelegramChats();
      setChats(res.chats);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'चैनल सूची लोड नहीं हुई।');
    } finally {
      setLoadingChats(false);
    }
  };

  const handleDetectChannels = async () => {
    setAuthError('');
    setChannelMsg('');
    setDetectingChannels(true);
    try {
      const list = await api.detectBotChannels(botToken);
      setDetectedChannels(list);
      if (list.length === 0) {
        setAuthError(
          'कोई नया चैनल संदेश नहीं मिला। कृपया अपने चैनल में एक छोटा मैसेज (जैसे Hi) भेजें या सीधे Channel ID (-100...) दर्ज करें।',
        );
      } else if (list.length === 1) {
        setChannelId(list[0].id);
        setChannelMsg(`चैनल मिला: ${list[0].title} (${list[0].id})`);
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'चैनल खोजने में समस्या आई।');
    } finally {
      setDetectingChannels(false);
    }
  };

  const handleConnectBot = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setChannelMsg('');
    setAuthBusy(true);
    try {
      await api.connectBotTelegram(botToken, channelId);
      setBotToken('');
      await onStatusChange();
      await loadChats();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Telegram Bot से जुड़ने में समस्या आई।');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSwitchBotChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannelIdInput.trim()) return;
    setCreatingChannel(true);
    setAuthError('');
    setChannelMsg('');
    try {
      const updated = await api.switchBotChannel(newChannelIdInput);
      setNewChannelIdInput('');
      await onStatusChange();
      await loadChats();
      setChannelMsg(`स्टोरेज चैनल बदलकर "${updated.targetChatTitle}" (${updated.targetChatId}) सेट हो गया!`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'चैनल बदलने में त्रुटि हुई।');
    } finally {
      setCreatingChannel(false);
    }
  };

  const handleSelectTarget = async (chat: TelegramDialog) => {
    setChannelMsg('');
    try {
      await api.setTargetChat(chat.id, chat.title);
      await onStatusChange();
      setChannelMsg(`डिफ़ॉल्ट स्टोरेज चैनल चुना गया: ${chat.title}`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'चैनल सेव नहीं हो सका।');
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newChannelName.trim()) return;
    setCreatingChannel(true);
    setAuthError('');
    try {
      const res = await api.createPrivateChannel(newChannelName.trim(), 'VidyaVault Study Storage');
      setNewChannelName('');
      await onStatusChange();
      await loadChats();
      setChannelMsg(`नया प्राइवेट चैनल "${res.channel.title}" बन गया और सेट हो गया!`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'चैनल बनाने में त्रुटि हुई।');
    } finally {
      setCreatingChannel(false);
    }
  };

  const handleDisconnect = async () => {
    await api.disconnectTelegram();
    setChats([]);
    setDetectedChannels([]);
    setChannelMsg('');
    await onStatusChange();
  };

  const handleRunSync = async () => {
    setSyncRunning(true);
    setSyncLog('Telegram चैनल से नई फाइलें खोजी जा रही हैं...');
    setAuthError('');
    let offsetId = 0;
    let totalImported = 0;
    let totalScanned = 0;
    let batchLoops = 0;

    try {
      while (batchLoops < 25) {
        batchLoops++;
        const res = await api.syncTelegramBatch({
          chatId: syncChatId || status.targetChatId,
          batchId: syncBatchId ? Number(syncBatchId) : null,
          folderId: syncFolderId ? Number(syncFolderId) : null,
          offsetId,
          limit: 100,
        });
        totalImported += res.importedCount;
        totalScanned += res.scannedCount;
        setSyncLog(
          `स्कैन प्रगति: ${totalScanned} मीडिया फाइलें जाँची गईं · ${totalImported} नई फाइलें जोड़ी गईं...`,
        );
        if (!res.hasMore || res.nextOffsetId === offsetId || res.nextOffsetId === 0) {
          break;
        }
        offsetId = res.nextOffsetId;
      }
      setSyncLog(
        totalImported > 0
          ? `सिंक पूरा हुआ! कुल ${totalImported} नई वीडियो/PDF फाइलें आपके पोर्टल में जुड़ गई हैं।`
          : 'स्कैन पूरा हुआ — कोई नई मीडिया पोस्ट नहीं मिली (चैनल में Bot जोड़ने के बाद भेजी गई फाइलें ही यहाँ दिखती हैं)।',
      );
      await onSyncedFiles();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'सिंक के दौरान समस्या आई।');
    } finally {
      setSyncRunning(false);
    }
  };

  const batchFolders = folders.filter((f) =>
    syncBatchId ? f.batch_id === Number(syncBatchId) : f.batch_id === null,
  );

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Telegram क्लाउड कनेक्शन (बिना OTP)</h2>
            <p className="text-xs text-slate-500">
              केवल Bot Token और Channel ID डालकर सीधे अपनी फाइलें Telegram चैनल में सेव करें
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="बंद करें"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Segmented tabs */}
        <div className="px-6 pt-4">
          <div className="inline-flex p-1 bg-slate-100 rounded-lg gap-1">
            <button
              type="button"
              onClick={() => setTab('connect')}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === 'connect' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              1. Telegram Bot व चैनल
            </button>
            <button
              type="button"
              onClick={() => setTab('sync')}
              disabled={!status.connected}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                tab === 'sync' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              2. चैनल से फाइलें सिंक करें
            </button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto space-y-5">
          {authError && (
            <div className="flex items-start gap-2.5 rounded-lg bg-red-50 border border-red-200 p-3.5 text-sm text-red-700">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          {channelMsg && (
            <div className="rounded-lg bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-sm text-blue-800">
              {channelMsg}
            </div>
          )}

          {tab === 'connect' && !status.connected && (
            <div className="space-y-5">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-sm text-slate-700 space-y-1.5">
                <p className="font-semibold text-slate-900">बिना OTP के सीधे Bot Token से कैसे जोड़ें?</p>
                <p>
                  1. Telegram में <span className="font-mono font-medium">@BotFather</span> से अपना Bot Token लें।
                </p>
                <p>
                  2. अपने स्टोरेज चैनल (जैसे <strong>My Study Cloud</strong>) में जाकर उस Bot को <strong>Admin</strong> बनाएँ, और नीचे Bot Token व Channel ID (जैसे <span className="font-mono">-100...</span>) डालें।
                </p>
              </div>

              <form onSubmit={handleConnectBot} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Telegram Bot Token (@BotFather से मिला कोड)
                  </label>
                  <input
                    type="text"
                    required
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder="उदा. 1234567890:AAH9fHpf..."
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-sm font-medium text-slate-700">
                      Telegram Channel ID (या @username)
                    </label>
                    <button
                      type="button"
                      onClick={handleDetectChannels}
                      disabled={detectingChannels || !botToken.trim()}
                      className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-50 whitespace-nowrap"
                    >
                      {detectingChannels ? 'खोज रहा है...' : 'चैनल ID ऑटो-खोजें'}
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={channelId}
                    onChange={(e) => setChannelId(e.target.value)}
                    placeholder="उदा. -1005865308874"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono"
                  />
                </div>

                {detectedChannels.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-slate-600">मिले हुए चैनल (चुनने के लिए क्लिक करें):</p>
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                      {detectedChannels.map((ch) => (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setChannelId(ch.id)}
                          className={`w-full flex items-center justify-between px-3.5 py-2 text-left text-sm ${
                            channelId.trim() === ch.id ? 'bg-blue-50 text-blue-900 font-semibold' : 'hover:bg-slate-50'
                          }`}
                        >
                          <span className="truncate">{ch.title}</span>
                          <span className="text-xs font-mono text-slate-500 shrink-0">{ch.id}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={authBusy}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-60 whitespace-nowrap"
                >
                  <Send className="w-4 h-4" />
                  {authBusy ? 'चैनल और बॉट जाँच रहा है...' : 'बिना OTP Telegram जोड़ें'}
                </button>
              </form>
            </div>
          )}

          {tab === 'connect' && status.connected && (
            <div className="space-y-6">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4">
                <div className="flex items-center gap-3 min-w-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 truncate">
                      जुड़ा हुआ खाता: {status.user?.firstName} {status.user?.lastName}
                    </p>
                    <p className="text-xs text-slate-600 font-mono truncate">
                      {status.user?.username ? `@${status.user.username} · ` : ''}
                      {status.user?.phone}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  हटाएँ
                </button>
              </div>

              {isBotMode ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-slate-200 p-4 space-y-1">
                    <p className="text-xs font-medium text-slate-500">सक्रिय स्टोरेज चैनल</p>
                    <p className="text-sm font-bold text-slate-900">{status.targetChatTitle}</p>
                    <p className="text-xs font-mono text-slate-600">{status.targetChatId}</p>
                  </div>

                  <form onSubmit={handleSwitchBotChannel} className="space-y-2.5">
                    <label className="block text-sm font-semibold text-slate-900">
                      दूसरा Storage चैनल ID बदलें (वैकल्पिक)
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newChannelIdInput}
                        onChange={(e) => setNewChannelIdInput(e.target.value)}
                        placeholder="-100..."
                        className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-sm font-mono"
                      />
                      <button
                        type="submit"
                        disabled={creatingChannel || !newChannelIdInput.trim()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {creatingChannel ? 'जाँच रहा है...' : 'चैनल बदलें'}
                      </button>
                    </div>
                  </form>
                </div>
              ) : (
                <>
                  {/* Create Private Channel */}
                  <form onSubmit={handleCreateChannel} className="space-y-2.5">
                    <label className="block text-sm font-semibold text-slate-900">
                      नया प्राइवेट Storage चैनल बनाएँ
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newChannelName}
                        onChange={(e) => setNewChannelName(e.target.value)}
                        placeholder="उदा. My Study Vault 2026"
                        className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={creatingChannel || !newChannelName.trim()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-medium disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <Plus className="w-4 h-4" />
                        {creatingChannel ? 'बन रहा है...' : 'चैनल बनाएँ'}
                      </button>
                    </div>
                  </form>

                  {/* Select Storage Channel */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-semibold text-slate-900">
                        फाइलें सेव करने के लिए चैनल चुनें (वर्तमान: {status.targetChatTitle})
                      </label>
                      <button
                        type="button"
                        onClick={loadChats}
                        disabled={loadingChats}
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingChats ? 'animate-spin' : ''}`} />
                        रीफ़्रेश करें
                      </button>
                    </div>

                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-56 overflow-y-auto">
                      {chats
                        .filter((c) => c.canPost)
                        .map((chat) => {
                          const isActive = chat.id === status.targetChatId;
                          return (
                            <button
                              key={chat.id}
                              type="button"
                              onClick={() => handleSelectTarget(chat)}
                              className={`w-full flex items-center justify-between px-4 py-2.5 text-left text-sm transition-colors ${
                                isActive ? 'bg-blue-50 text-blue-900 font-semibold' : 'hover:bg-slate-50 text-slate-800'
                              }`}
                            >
                              <span className="truncate pr-3">{chat.title}</span>
                              <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                                {isActive ? 'सक्रिय' : chat.type === 'saved' ? 'प्राइवेट' : 'चैनल'}
                              </span>
                            </button>
                          );
                        })}
                      {chats.length === 0 && !loadingChats && (
                        <div className="p-4 text-sm text-slate-500 text-center">कोई चैनल नहीं मिला।</div>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'sync' && status.connected && (
            <div className="space-y-5">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-4 text-sm text-slate-700">
                {isBotMode
                  ? 'यदि आपने अपने Telegram चैनल में Bot जोड़ने के बाद हाल ही में कोई वीडियो या PDF पोस्ट किए हैं, तो उन्हें यहाँ एक क्लिक में अपने कोर्स/फोल्डर में सिंक कर सकते हैं।'
                  : 'यदि आपके किसी Telegram चैनल या Saved Messages में पहले से ही बहुत सारे वीडियो और PDF रखे हैं, तो आप उन्हें बिना दोबारा अपलोड किए सीधे इस ऐप में ला सकते हैं।'}
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    किस Telegram चैनल/स्रोत से फाइलें लानी हैं?
                  </label>
                  <select
                    value={syncChatId || status.targetChatId}
                    onChange={(e) => setSyncChatId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
                  >
                    {chats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      किस बैच में रखें?
                    </label>
                    <select
                      value={syncBatchId}
                      onChange={(e) => {
                        setSyncBatchId(e.target.value);
                        setSyncFolderId('');
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
                    >
                      <option value="">जनरल ड्राइव (बिना बैच)</option>
                      {batches.map((b) => (
                        <option key={b.id} value={String(b.id)}>
                          {b.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      किस फोल्डर / अध्याय में रखें?
                    </label>
                    <select
                      value={syncFolderId}
                      onChange={(e) => setSyncFolderId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
                    >
                      <option value="">मुख्य फोल्डर (Root)</option>
                      {batchFolders.map((f) => (
                        <option key={f.id} value={String(f.id)}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {syncLog && (
                  <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-900">
                    {syncLog}
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleRunSync}
                  disabled={syncRunning}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-60 whitespace-nowrap"
                >
                  <FolderSync className={`w-4 h-4 ${syncRunning ? 'animate-spin' : ''}`} />
                  {syncRunning ? 'सिंक चल रहा है...' : 'Telegram से फाइलें सिंक करें'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
