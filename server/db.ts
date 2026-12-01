import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let DATA_DIR = path.resolve(process.cwd(), 'data');
try {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.accessSync(DATA_DIR, fs.constants.W_OK);
} catch {
  DATA_DIR = path.join('/tmp', 'vidyavault-data');
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

const DB_PATH = path.join(DATA_DIR, 'vidyavault.db');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS vault_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',
    cover_key TEXT NOT NULL DEFAULT 'lecture',
    telegram_chat_id TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER REFERENCES batches(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
    folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    original_name TEXT NOT NULL,
    file_type TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    telegram_chat_id TEXT NOT NULL,
    telegram_message_id INTEGER NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    watched_sec INTEGER NOT NULL DEFAULT 0,
    is_completed INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_folders_batch_parent ON folders(batch_id, parent_id);
  CREATE INDEX IF NOT EXISTS idx_files_batch_folder_type ON files(batch_id, folder_id, file_type);
  CREATE INDEX IF NOT EXISTS idx_files_starred ON files(is_starred);
  CREATE INDEX IF NOT EXISTS idx_files_created ON files(created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_files_tg_unique ON files(telegram_chat_id, telegram_message_id);
`);

export interface BatchRow {
  id: number;
  title: string;
  subtitle: string;
  cover_key: string;
  telegram_chat_id: string;
  created_at: number;
}

export interface FolderRow {
  id: number;
  batch_id: number | null;
  parent_id: number | null;
  name: string;
  sort_order: number;
  created_at: number;
}

export interface FileRow {
  id: number;
  batch_id: number | null;
  folder_id: number | null;
  title: string;
  original_name: string;
  file_type: 'video' | 'pdf' | 'audio' | 'document';
  mime_type: string;
  size_bytes: number;
  duration_sec: number;
  telegram_chat_id: string;
  telegram_message_id: number;
  notes: string;
  watched_sec: number;
  is_completed: number;
  is_starred: number;
  created_at: number;
}

export function getConfig(key: string): string | null {
  const row = db.prepare('SELECT value FROM vault_config WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : null;
}

export function setConfig(key: string, value: string): void {
  db.prepare(
    'INSERT INTO vault_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}

export function deleteConfig(key: string): void {
  db.prepare('DELETE FROM vault_config WHERE key = ?').run(key);
}
