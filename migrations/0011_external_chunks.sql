-- 1.0.1: payload снимков и AI-пакетов режется на куски.
-- Одна строка D1 вмещает 2 000 000 байт, а заявленные потолки —
-- 4 млн символов у снимка и 8 млн у AI-пакета. Только аддитивно:
-- новые строки пишут payload='' и payload_len, куски лежат здесь;
-- старые строки 1.0.0 с payload целиком читаются как раньше.
CREATE TABLE IF NOT EXISTS external_payload_chunks (
  kind TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  chunk TEXT NOT NULL,
  PRIMARY KEY (kind, owner_id, idx)
);

ALTER TABLE public_snapshots ADD COLUMN payload_len INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_grants ADD COLUMN payload_len INTEGER NOT NULL DEFAULT 0;
