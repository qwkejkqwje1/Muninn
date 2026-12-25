-- Таблицы виджета раньше создавал сам воркер на каждом запросе.
-- IF NOT EXISTS: на живой базе, где они уже есть, миграция ничего
-- не меняет. Применить ДО деплоя воркера 0.6.57.
CREATE TABLE IF NOT EXISTS widget_tokens (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_used INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS widget_feed (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL
);
