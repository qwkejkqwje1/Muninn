CREATE TABLE IF NOT EXISTS cloud_objects (
    object_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    encrypted_size INTEGER NOT NULL,
    content_sha256 TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_head (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    manifest_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    saved_at INTEGER NOT NULL
);
