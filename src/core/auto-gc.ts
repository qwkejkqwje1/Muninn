// 1.0.8: автоматическая сборка мусора. Ручная кнопка удаляет всех
// кандидатов сразу, авто-чистка — только давно осиротевших: объект,
// на который ещё может ссылаться второе устройство со старым
// состоянием или неотправленной очередью, неделю не трогаем.
// 1.0.10 (аудит 1.0.9): возраст загрузки не равен времени
// осиротевания. Объект сначала запоминается как впервые замеченный
// ненужным и удаляется только через неделю после отметки; снова
// стал нужен — отметка сбрасывается. По умолчанию выключена.
import type { GcReport, Total } from "./gc-report"

export const AUTO_GC_AGE_MS = 7 * 24 * 60 * 60 * 1000
// Мелочь не гоняем по сети: ниже порога ждём, пока накопится.
export const AUTO_GC_MIN_BYTES = 5 * 1024 * 1024
export const AUTO_GC_MIN_COUNT = 200
// Полный проход без остатка — следующий не раньше чем через сутки:
// список объектов это скан реестра в D1. Незавершённый проход
// (вкладку закрыли, сеть упала) можно продолжить через 15 минут.
export const AUTO_GC_DONE_MS = 24 * 60 * 60 * 1000
export const AUTO_GC_RETRY_MS = 15 * 60 * 1000

export interface AutoGcState {
  lastAttemptAt: number
  lastFinishedAt: number
}

export function autoGcDue(state: AutoGcState, now: number): boolean {
  if (now - state.lastFinishedAt < AUTO_GC_DONE_MS) return false
  if (now - state.lastAttemptAt < AUTO_GC_RETRY_MS) return false
  return true
}

// Отметки первого обнаружения: id объекта → когда впервые замечен
// ненужным. Живут в localStorage устройства, которое чистит.
export type AutoGcSeen = Record<string, number>

export function loadAutoGcSeen(): AutoGcSeen {
  try {
    const parsed = JSON.parse(
      localStorage.getItem("muninn.autoGcSeen") || "{}")
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

export function saveAutoGcSeen(seen: AutoGcSeen): void {
  try {
    localStorage.setItem("muninn.autoGcSeen", JSON.stringify(seen))
  } catch { /* переполнен localStorage — отметки просто не сохранятся */ }
}

// Обновить отметки по свежему отчёту: новые кандидаты получают
// отметку сейчас, пропавшие из кандидатов (снова нужны или уже
// удалены) теряют её, остальные сохраняют первую дату.
export function updateAutoGcSeen(
  seen: AutoGcSeen, candidateIds: string[], now: number
): AutoGcSeen {
  const next: AutoGcSeen = {}
  for (const id of candidateIds)
    next[id] = seen[id] ?? now
  return next
}

export function autoGcPlan(
  report: GcReport, now: number, seen: AutoGcSeen = {}
): { ids: string[]; total: Total; worthIt: boolean } {
  const old = report.candidates.filter(candidate =>
    candidate.created <= now - AUTO_GC_AGE_MS &&
    seen[candidate.id] !== undefined &&
    seen[candidate.id] <= now - AUTO_GC_AGE_MS)
  const total: Total = {
    count: old.length,
    bytes: old.reduce((sum, candidate) => sum + candidate.size, 0)
  }
  return {
    ids: old.map(candidate => candidate.id),
    total,
    worthIt: total.bytes >= AUTO_GC_MIN_BYTES ||
      total.count >= AUTO_GC_MIN_COUNT
  }
}
