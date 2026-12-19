-- Токены доверенных устройств и сканеров ящика. В базе только
-- SHA-256 токена: утечка базы не даёт доступа.
CREATE TABLE IF NOT EXISTS device_tokens (
  token_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('full', 'inbox')),
  created_at INTEGER NOT NULL,
  last_used INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_device_tokens_device
  ON device_tokens(device_id);
