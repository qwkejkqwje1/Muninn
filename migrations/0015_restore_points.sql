-- 1.0.31: точки восстановления. Дата публикации манифеста отдельная
-- от created_at реестра: created_at обновляется проверкой наличия
-- (exists/dedup touch), и дневная точка от него «молодела».
ALTER TABLE cloud_objects ADD COLUMN published_at INTEGER;

CREATE TABLE IF NOT EXISTS restore_points (
  manifest_id TEXT PRIMARY KEY NOT NULL,
  generation INTEGER NOT NULL,
  published_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_restore_points_published
  ON restore_points(published_at);
