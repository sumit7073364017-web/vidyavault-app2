import React, { useEffect, useState } from 'react';
import { X, BookOpen } from 'lucide-react';
import { api } from '../api/client.ts';
import type { Batch } from '../types.ts';
import { BATCH_COVER_IMAGES } from '../utils/format.ts';

interface BatchModalProps {
  open: boolean;
  editingBatch: Batch | null;
  onClose: () => void;
  onSaved: (batch: Batch) => void;
}

const COVER_OPTIONS: { key: 'lecture' | 'notes' | 'archive'; label: string }[] = [
  { key: 'lecture', label: 'लेक्चर क्लासरूम' },
  { key: 'notes', label: 'नोट्स व किताबें' },
  { key: 'archive', label: 'स्टडी लाइब्रेरी' },
];

export const BatchModal: React.FC<BatchModalProps> = ({ open, editingBatch, onClose, onSaved }) => {
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [coverKey, setCoverKey] = useState<'lecture' | 'notes' | 'archive'>('lecture');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setTitle(editingBatch?.title || '');
      setSubtitle(editingBatch?.subtitle || '');
      setCoverKey(editingBatch?.cover_key || 'lecture');
      setError('');
    }
  }, [open, editingBatch]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('कृपया बैच का नाम लिखें।');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const saved = editingBatch
        ? await api.updateBatch(editingBatch.id, {
            title: title.trim(),
            subtitle: subtitle.trim(),
            coverKey,
          })
        : await api.createBatch({
            title: title.trim(),
            subtitle: subtitle.trim(),
            coverKey,
          });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'बैच सेव नहीं हो सका।');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-bold text-slate-900">
            {editingBatch ? 'बैच संपादित करें' : 'नया स्टडी बैच बनाएँ'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="बंद करें"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">बैच / कोर्स का नाम</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="उदा. Lakshya JEE 2026 या UPSC GS Paper 1"
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">विवरण (वैकल्पिक)</label>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="उदा. सभी लेक्चर वीडियो, DPP और हैंडरिटन नोट्स"
              className="w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">कवर थीम चुनें</label>
            <div className="grid grid-cols-3 gap-3">
              {COVER_OPTIONS.map((opt) => {
                const selected = coverKey === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setCoverKey(opt.key)}
                    className={`rounded-lg border overflow-hidden text-left transition-all ${
                      selected ? 'border-blue-700 ring-2 ring-blue-700/20' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="aspect-video bg-slate-100 relative overflow-hidden">
                      <img
                        src={BATCH_COVER_IMAGES[opt.key]}
                        alt={opt.label}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <div className="sr-only">
                        <BookOpen className="w-4 h-4" />
                      </div>
                    </div>
                    <div className="px-2 py-1.5 text-xs font-medium text-slate-800 truncate">{opt.label}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              रद्द करें
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-60 whitespace-nowrap"
            >
              {saving ? 'सेव हो रहा है...' : editingBatch ? 'बदलाव सेव करें' : 'बैच बनाएँ'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
