-- Названия папок для клиппера: только шифротекст.
CREATE TABLE IF NOT EXISTS clipper_targets (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload TEXT NOT NULL
);
