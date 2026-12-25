-- Счётчик записей за сутки: раньше таблица создавалась воркером перед
-- каждой записью объекта. На живой базе миграция ничего не меняет.
CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT,
  store TEXT,
  writes INTEGER,
  PRIMARY KEY (day, store)
);
