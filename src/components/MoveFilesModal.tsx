import React, { useEffect, useState } from 'react';
import { X, FolderInput } from 'lucide-react';
import { api } from '../api/client.ts';
import type { Batch, Folder } from '../types.ts';

interface MoveFilesModalProps {
  open: boolean;
  fileIds: number[];
  batches: Batch[];
  initialBatchId: number | null;
  onClose: () => void;
  onMoved: () => Promise<void>;
}

export const MoveFilesModal: React.FC<MoveFilesModalProps> = ({
  open,
  fileIds,
  batches,
  initialBatchId,
  onClose,
  onMoved,
}) => {
  const [selectedBatchId, setSelectedBatchId] = useState<string>(
    initialBatchId ? String(initialBatchId) : '',
  );
  const [selectedFolderId, setSelectedFolderId] = useState<string>('');
  const [folders, setFolders] = useState<Folder[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSelectedBatchId(initialBatchId ? String(initialBatchId) : '');
    setSelectedFolderId('');
    setError('');
  }, [open, initialBatchId]);

  useEffect(() => {
    if (!open) return;
    const bArg = selectedBatchId ? Number(selectedBatchId) : 'general';
    api
      .listFolders(bArg)
      .then(setFolders)
      .catch(() => setFolders([]));
  }, [open, selectedBatchId]);

  if (!open) return null;

  const handleMove = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.bulkMoveFiles(
        fileIds,
        selectedBatchId ? Number(selectedBatchId) : null,
        selectedFolderId ? Number(selectedFolderId) : null,
      );
      await onMoved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'फाइलें मूव करने में समस्या आई।');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-bold text-slate-900">
            {fileIds.length} फाइलें दूसरे स्थान पर भेजें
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

        <form onSubmit={handleMove} className="p-6 space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">बैच चुनें</label>
            <select
              value={selectedBatchId}
              onChange={(e) => {
                setSelectedBatchId(e.target.value);
                setSelectedFolderId('');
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
            <label className="block text-sm font-medium text-slate-700 mb-1">फोल्डर / अध्याय चुनें</label>
            <select
              value={selectedFolderId}
              onChange={(e) => setSelectedFolderId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm"
            >
              <option value="">मुख्य फोल्डर (Root)</option>
              {folders.map((f) => (
                <option key={f.id} value={String(f.id)}>
                  {f.name}
                </option>
              ))}
            </select>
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
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold disabled:opacity-60 whitespace-nowrap"
            >
              <FolderInput className="w-4 h-4" />
              {busy ? 'मूव हो रहा है...' : 'यहाँ मूव करें'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
