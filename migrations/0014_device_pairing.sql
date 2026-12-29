-- 1.0.29: QR-сопряжение нового устройства.
-- Сервер хранит только SHA-256 одноразового кода и секрета получения,
-- публичный эфемерный ключ нового устройства и шифротекст пакета
-- (ключ хранилища + токен устройства внутри AES-GCM). Ни мастер-пароль,
-- ни ключ хранилища, ни токен устройства открытым текстом сюда не попадают.
CREATE TABLE IF NOT EXISTS device_pairings (
  id TEXT PRIMARY KEY NOT NULL,
  code_hash TEXT NOT NULL,
  creator_device_id TEXT,
  creator_admin INTEGER NOT NULL DEFAULT 0,
  vault_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'claimed', 'approved', 'consumed',
               'cancelled', 'expired')
  ),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claim_device_id TEXT,
  claim_name TEXT,
  claim_public_key TEXT,
  claim_secret_hash TEXT,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_pairings_expires
  ON device_pairings(expires_at);

-- Токен, выпущенный сопряжением с доверенного устройства, отзывается
-- вместе с выпустившим устройством: иначе сопряжение обходило бы отзыв
-- заранее выпущенным вторым доступом. У главного ключа здесь NULL.
ALTER TABLE device_tokens ADD COLUMN issued_by_device_id TEXT;

CREATE INDEX IF NOT EXISTS idx_device_tokens_issued_by
  ON device_tokens(issued_by_device_id);
