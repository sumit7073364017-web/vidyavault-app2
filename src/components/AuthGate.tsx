import React, { useState } from 'react';
import { Lock, KeyRound, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { api, setAuthToken } from '../api/client.ts';

interface AuthGateProps {
  configured: boolean;
  envLocked: boolean;
  onUnlocked: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ configured, envLocked, onUnlocked }) => {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!configured) {
      if (passcode.trim().length < 4) {
        setError('कृपया कम से कम 4 अक्षरों का पासकोड चुनें।');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('दोनों पासकोड एक जैसे नहीं हैं।');
        return;
      }
    } else if (!passcode.trim()) {
      setError('कृपया अपना पासकोड दर्ज करें।');
      return;
    }

    setLoading(true);
    try {
      const res = configured ? await api.login(passcode.trim()) : await api.setupPasscode(passcode.trim());
      setAuthToken(res.token);
      onUnlocked();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'लॉगिन करने में समस्या आई।');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-lg bg-blue-700 text-white flex items-center justify-center shrink-0">
            {configured ? <Lock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">VidyaVault</h1>
            <p className="text-xs text-slate-500">निजी Telegram स्टडी और फाइल पोर्टल</p>
          </div>
        </div>

        <div className="mb-6 pb-5 border-b border-slate-100">
          <h2 className="text-base font-semibold text-slate-900 mb-1.5">
            {configured ? 'अपना निजी वॉल्ट अनलॉक करें' : 'पहली बार अपना गुप्त पासकोड सेट करें'}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {configured
              ? 'यह पोर्टल केवल आपके निजी उपयोग के लिए सुरक्षित है। आगे बढ़ने के लिए अपना मास्टर पासकोड डालें।'
              : 'ताकि इस ऐप और आपके Telegram डेटा को केवल आप ही खोल सकें, कृपया एक निजी मास्टर पासकोड बनाएँ।'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              {configured ? 'मास्टर पासकोड' : 'नया पासकोड (कम से कम 4 अक्षर)'}
            </label>
            <div className="relative">
              <input
                type={showPasscode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="यहाँ पासकोड लिखें..."
                autoFocus
                className="w-full rounded-lg border border-slate-300 bg-white pl-10 pr-11 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <button
                type="button"
                onClick={() => setShowPasscode((v) => !v)}
                aria-label={showPasscode ? 'पासकोड छुपाएँ' : 'पासकोड दिखाएँ'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 rounded"
              >
                {showPasscode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {!configured && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                पासकोड दोबारा लिखें
              </label>
              <input
                type={showPasscode ? 'text' : 'password'}
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="पासकोड की पुष्टि करें..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white text-sm font-semibold transition-colors whitespace-nowrap"
          >
            {loading
              ? 'जाँच हो रही है...'
              : configured
                ? 'वॉल्ट खोलें'
                : 'पासकोड सेव करें और शुरू करें'}
          </button>

          <p className="text-xs text-slate-500 text-center">
            आपका पासकोड सुरक्षित रूप से आपके इसी ब्राउज़र में सेव रहता है।
          </p>
        </form>
      </div>
    </div>
  );
};
