export type FileType = 'video' | 'pdf' | 'audio' | 'document';

export interface Batch {
  id: number;
  title: string;
  subtitle: string;
  cover_key: 'lecture' | 'notes' | 'archive';
  telegram_chat_id: string;
  created_at: number;
  file_count?: number;
  video_count?: number;
  pdf_count?: number;
  total_bytes?: number;
}

export interface Folder {
  id: number;
  batch_id: number | null;
  parent_id: number | null;
  name: string;
  sort_order: number;
  created_at: number;
}

export interface FileItem {
  id: number;
  batch_id: number | null;
  folder_id: number | null;
  title: string;
  original_name: string;
  file_type: FileType;
  mime_type: string;
  size_bytes: number;
  duration_sec: number;
  telegram_chat_id: string;
  telegram_message_id: number;
  telegram_file_id?: string;
  notes: string;
  watched_sec: number;
  is_completed: number;
  is_starred: number;
  created_at: number;
}

export interface VaultStats {
  totalFiles: number;
  totalBytes: number;
  videoCount: number;
  pdfCount: number;
  completedVideos: number;
  batchCount: number;
}

export interface TelegramStatus {
  connected: boolean;
  configured: boolean;
  mode?: 'bot' | 'user';
  botUsername?: string;
  user: {
    id: string;
    firstName: string;
    lastName: string;
    username: string;
    phone: string;
  } | null;
  targetChatId: string;
  targetChatTitle: string;
  error?: string;
}

export interface TelegramDialog {
  id: string;
  title: string;
  type: 'saved' | 'channel' | 'group';
  canPost: boolean;
}

export interface UploadTask {
  id: string;
  file: File;
  title: string;
  batchId: number | null;
  folderId: number | null;
  targetChatId: string;
  status: 'queued' | 'uploading' | 'paused' | 'committing' | 'completed' | 'error' | 'cancelled';
  uploadedBytes: number;
  totalBytes: number;
  currentPart: number;
  totalParts: number;
  speedBytesPerSec: number;
  error?: string;
}
