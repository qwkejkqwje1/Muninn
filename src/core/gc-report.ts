// Отчёт о мусоре реестра. Только читает и считает: удаления здесь нет.
import type { V2State } from "./crypto"
import { historyObjectIds } from "./history"
import type { Vault } from "./models"
import { currentObjectIds, type ObjectMeta } from "./orphans"

export const FRESH_MS = 10 * 60 * 1000

export const GC_REASONS = {
  manifest: "Старые оглавления хранилища (манифесты)",
  reupload: "Старше всех живых объектов (вероятно, до смены ключа или восстановления)",
  duplicate: "Вероятные дубли вложений (тот же размер, что у живого)",
  note: "Прежние версии заметок вне истории",
  other: "Прочее"
} as const

export type GcReason = keyof typeof GC_REASONS

export interface Total { count: number; bytes: number }

export interface GcReport {
  createdAt: number
  total: Total
  live: Total
  history: Total
  fresh: Total
  reasons: Record<GcReason, Total>
  candidates: (ObjectMeta & { reason: GcReason })[]
  // Живые ссылки, которых нет в реестре: признак потери, не мусор.
  missing: string[]
}

export function buildGcReport(
  state: V2State, vault: Vault, objects: ObjectMeta[], now = Date.now(),
  // 1.0.31: объекты точек восстановления считаются живыми.
  protectedIds?: Set<string>
): GcReport {
  const live = currentObjectIds(state, vault)
  for (const id of protectedIds ?? []) live.add(id)
  const history = new Set(historyObjectIds(state.history))
  const zero = (): Total => ({ count: 0, bytes: 0 })
  const add = (total: Total, object: ObjectMeta) => {
    total.count++
    total.bytes += object.size
  }
  const report: GcReport = {
    createdAt: now, total: zero(), live: zero(), history: zero(),
    fresh: zero(), candidates: [], missing: [],
    reasons: {
      manifest: zero(), reupload: zero(), duplicate: zero(),
      note: zero(), other: zero()
    }
  }

  let oldestLive = Infinity
  const liveSizes = new Set<number>()
  const known = new Set<string>()
  for (const object of objects) {
    known.add(object.id)
    if (!live.has(object.id) || object.id === "header") continue
    oldestLive = Math.min(oldestLive, object.created)
    if (object.kind === "attachment") liveSizes.add(object.size)
  }
  report.missing = [...live].filter(id => !known.has(id))

  for (const object of objects) {
    add(report.total, object)
    if (live.has(object.id)) add(report.live, object)
    else if (history.has(object.id)) add(report.history, object)
    else if (object.created >= now - FRESH_MS) add(report.fresh, object)
    else {
      const reason: GcReason =
        object.kind === "manifest" ? "manifest"
          : object.created < oldestLive ? "reupload"
          : object.kind === "attachment" && liveSizes.has(object.size)
            ? "duplicate"
          : object.kind === "note" ? "note" : "other"
      add(report.reasons[reason], object)
      report.candidates.push({ ...object, reason })
    }
  }
  return report
}

export function gcReportCsv(report: GcReport): string {
  return ["id;тип;байт;создан;причина",
    ...report.candidates.map(c => [
      c.id, c.kind, c.size, new Date(c.created).toISOString(),
      GC_REASONS[c.reason]
    ].join(";"))
  ].join("\n")
}
