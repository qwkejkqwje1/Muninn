CREATE TABLE IF NOT EXISTS cloud_snapshots (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,

    snapshot_id TEXT NOT NULL UNIQUE,

    parent_id TEXT NOT NULL UNIQUE,

    vault_id TEXT NOT NULL,

    revision INTEGER NOT NULL,

    object_key TEXT NOT NULL UNIQUE,

    encrypted_size INTEGER NOT NULL,

    content_sha256 TEXT NOT NULL,

    created_at INTEGER NOT NULL,

    CHECK (revision >= 1),

    CHECK (encrypted_size > 0)
);

CREATE INDEX IF NOT EXISTS
    idx_cloud_snapshots_sequence
ON cloud_snapshots(sequence DESC);

CREATE INDEX IF NOT EXISTS
    idx_cloud_snapshots_vault
ON cloud_snapshots(vault_id, revision DESC);
