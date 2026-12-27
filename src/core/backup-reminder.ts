// 1.0.6: метка последней скачанной резервной копии .muninn.
// Только локально и только время: браузер не подтверждает, что
// файл действительно сохранён, поэтому формулировка — «скачивалась».
const KEY = "muninn.lastBackupAt"

export function markBackupDownloaded(now: number = Date.now()): void {
  try {
    localStorage.setItem(KEY, String(now))
  } catch { /* приватный режим и т.п. — напоминание не критично */ }
}

export function lastBackupAt(): number | null {
  try {
    const raw = localStorage.getItem(KEY)
    const value = raw ? Number(raw) : NaN
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export function backupReminderText(now: number = Date.now()): string {
  const at = lastBackupAt()
  if (!at) {
    return "Резервная копия .muninn с этого устройства ещё не " +
      "скачивалась. Копию стоит держать вне облака: она спасает " +
      "и от потери доступа, и от порчи данных на сервере."
  }
  const days = Math.floor((now - at) / 86_400_000)
  const when = new Date(at).toLocaleDateString("ru-RU")
  if (days >= 30) {
    return "Последняя копия .muninn скачивалась " + when +
      " — больше месяца назад. Стоит скачать свежую и проверить " +
      "её панелью ниже."
  }
  return "Последняя копия .muninn скачивалась " + when +
    ". Проверять её можно панелью ниже, не трогая живое хранилище."
}
