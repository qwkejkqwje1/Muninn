-- 1.0 внешний контур. Только аддитивно, формат хранилища не меняется.
-- Публичные снимки: payload — шифротекст AES-256-GCM, ключ только во
-- фрагменте ссылки у владельца и получателя, на сервер не попадает.
-- Заголовка заметки здесь нет: сервер не знает, что опубликовано.
CREATE TABLE IF NOT EXISTS public_snapshots (
  id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_public_expires
  ON public_snapshots(expires_at);

-- AI-доступ scoped-ключом: пакет выбранного объёма зашифрован отдельным
-- ключом, который сервер не видит; токен доступа хранится только хэшем.
-- Область (папка/тег/задачи) и подпись на сервер не передаются.
CREATE TABLE IF NOT EXISTS ai_grants (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  note_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_read_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ai_grants_expires
  ON ai_grants(expires_at);

-- Журнал выдач/чтений/отзывов AI-доступа. Текста заметок здесь нет.
CREATE TABLE IF NOT EXISTS ai_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id TEXT NOT NULL,
  event TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_journal_at ON ai_journal(at);
