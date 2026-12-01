import React, { useState } from 'react';
import { Pause, Play, X, ChevronDown, ChevronUp, CheckCircle2, AlertCircle, Upload } from 'lucide-react';
import type { UploadTask } from '../types.ts';
import { formatBytes } from '../utils/format.ts';

interface UploadDrawerProps {
  tasks: UploadTask[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onCancel: (id: string) => void;
  onClearFinished: () => void;
}

export const UploadDrawer: React.FC<UploadDrawerProps> = ({
  tasks,
  onPause,
  onResume,
  onCancel,
  onClearFinished,
}) => {
  const [minimized, setMinimized] = useState(false);

  if (tasks.length === 0) return null;

  const activeCount = tasks.filter(
    (t) => t.status === 'uploading' || t.status === 'queued' || t.status === 'committing',
  ).length;

  return (
    <div className="fixed bottom-4 right-4 z-40 w-full max-w-sm bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 bg-slate-900 text-white">
        <div className="flex items-center gap-2 min-w-0">
          <Upload className="w-4 h-4 text-blue-300 shrink-0" />
          <span className="text-sm font-semibold truncate">
            {activeCount > 0 ? `अपलोड जारी (${activeCount})` : `अपलोड सूची (${tasks.length})`}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeCount === 0 && (
            <button
              type="button"
              onClick={onClearFinished}
              className="text-xs text-slate-300 hover:text-white whitespace-nowrap"
            >
              साफ़ करें
            </button>
          )}
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            aria-label={minimized ? 'बड़ा करें' : 'छोटा करें'}
            className="p-1 text-slate-300 hover:text-white rounded"
          >
            {minimized ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
          {tasks.map((task) => {
            const pct =
              task.totalBytes > 0 ? Math.min(100, Math.round((task.uploadedBytes / task.totalBytes) * 100)) : 0;
            return (
              <div key={task.id} className="p-3.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">{task.title}</p>
                    <p className="text-[11px] text-slate-500 font-mono">
                      {formatBytes(task.uploadedBytes)} / {formatBytes(task.totalBytes)}
                      {task.status === 'uploading' && task.speedBytesPerSec > 0
                        ? ` · ${formatBytes(task.speedBytesPerSec)}/s`
                        : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {task.status === 'uploading' && (
                      <button
                        type="button"
                        onClick={() => onPause(task.id)}
                        title="रोकें"
                        className="p-1 rounded text-slate-600 hover:bg-slate-100"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {task.status === 'paused' && (
                      <button
                        type="button"
                        onClick={() => onResume(task.id)}
                        title="फिर से शुरू करें"
                        className="p-1 rounded text-blue-700 hover:bg-blue-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(task.status === 'uploading' || task.status === 'paused' || task.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => onCancel(task.id)}
                        title="रद्द करें"
                        className="p-1 rounded text-red-600 hover:bg-red-50"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {task.status === 'completed' && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                    {task.status === 'error' && <AlertCircle className="w-4 h-4 text-red-600" />}
                  </div>
                </div>

                <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      task.status === 'error'
                        ? 'bg-red-600'
                        : task.status === 'completed'
                          ? 'bg-emerald-600'
                          : 'bg-blue-700'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-slate-500">
                    {task.status === 'queued' && 'कतार में...'}
                    {task.status === 'uploading' && `भाग ${task.currentPart} / ${task.totalParts}`}
                    {task.status === 'paused' && 'रुका हुआ'}
                    {task.status === 'committing' && 'Telegram चैनल में सहेजा जा रहा है...'}
                    {task.status === 'completed' && 'सफलतापूर्वक अपलोड हो गया'}
                    {task.status === 'cancelled' && 'रद्द किया गया'}
                    {task.status === 'error' && (task.error || 'अपलोड त्रुटि')}
                  </span>
                  <span className="font-mono text-slate-700">{pct}%</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
