// 1.0.8: автоматическая сборка мусора. Ручная кнопка удаляет всех
// кандидатов сразу, авто-чистка — только давно осиротевших: объект,
// на который ещё может ссылаться второе устройство со старым
// состоянием или неотправленной очередью, неделю не трогаем.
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

export function autoGcPlan(
  report: GcReport, now: number
): { ids: string[]; total: Total; worthIt: boolean } {
  const old = report.candidates.filter(
    candidate => candidate.created <= now - AUTO_GC_AGE_MS)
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
