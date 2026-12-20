-- Входящий ящик для внешнего API (добавление заметок и задач по токену mdt_... scope=inbox).
-- Записи хранятся здесь только до первого открытия Muninn: приложение зашифровывает их
-- локально (AES-256-GCM) в хранилище v2 и сразу удаляет из этой таблицы.
CREATE TABLE IF NOT EXISTS inbox_items (
  id TEXT PRIMARY KEY,
  device_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  folder TEXT NOT NULL,
  tags TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inbox_created ON inbox_items(created_at);
