// Локальный диагностический журнал: последние события и ошибки
// синхронизации, чтобы владелец мог показать точную причину сбоя,
// а не «ошибки по серверу периодически». Только на устройстве,
// в облако не отправляется, секретов и текста заметок не содержит.

export interface DiagEntry {
  at: number
  level: "info" | "error"
  message: string
}

const KEY = "muninn.diag-log"
const MAX = 200

export function readDiagLog(): DiagEntry[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function logDiag(level: DiagEntry["level"], message: string) {
  try {
    const entries = readDiagLog()
    entries.push({ at: Date.now(), level, message: message.slice(0, 300) })
    localStorage.setItem(KEY, JSON.stringify(entries.slice(-MAX)))
  } catch {
    // Журнал не должен ломать приложение.
  }
}

export function clearDiagLog() {
  try {
    localStorage.removeItem(KEY)
  } catch {}
}

export function formatDiagLog(entries: DiagEntry[]): string {
  return entries
    .map(e =>
      new Date(e.at).toLocaleString("ru-RU") +
      " [" + e.level + "] " + e.message
    )
    .join("\n")
}
