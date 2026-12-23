// Предупреждение о лимитах. Счётчик только этого устройства:
// точные цифры есть лишь в аналитике Cloudflare.
import { logDiag } from "./diag-log"

const WARN_WRITES = 700 // записей объектов с устройства за сутки
let pausedUntil = 0

export function backgroundPaused() {
  return Date.now() < pausedUntil
}

export function noteCloudError(code: string, message: string) {
  if (code === "QUOTA_EXCEEDED" || /limit exceeded|daily .*limit/i.test(message)) {
    pausedUntil = Date.now() + 30 * 60000
    logDiag("error", "Лимит Cloudflare: фоновые запросы остановлены на 30 минут.")
  }
}

export function countWrite() {
  try {
    const key = "muninn.writes." + new Date().toISOString().slice(0, 10)
    const count = Number(localStorage.getItem(key) ?? 0) + 1
    localStorage.setItem(key, String(count))
    if (count === WARN_WRITES) {
      logDiag("error", "С этого устройства за сутки 700 записей объектов. Заметки пишутся в D1, вложения в Koofr; точные лимиты — в панели «Записи за сегодня».")
    }
  } catch {
    // счётчик необязателен
  }
}
