// 1.0.8: авто-чистка берёт только давно осиротевших и не чаще
// расписания; свежий мусор и живые объекты ей недоступны по плану.
import { describe, expect, it } from "vitest"
import {
  AUTO_GC_AGE_MS, AUTO_GC_DONE_MS, AUTO_GC_RETRY_MS,
  autoGcDue, autoGcPlan
} from "./auto-gc"
import { buildGcReport } from "./gc-report"

const NOW = 100 * 24 * 60 * 60 * 1000
const obj = (id: string, kind: string, size: number, created: number) =>
  ({ id, kind, size, created })

function report(objects: ReturnType<typeof obj>[]) {
  return buildGcReport({
    manifestId: "m", generation: 1, attachments: {},
    noteObjects: { n: { objectId: "live", hash: "h", refs: [] } },
    history: {}
  }, { notes: [] } as never, objects, NOW)
}

describe("авто-чистка мусора", () => {
  it("берёт кандидатов старше недели, свежих не трогает", () => {
    const plan = autoGcPlan(report([
      obj("live", "note", 10, NOW - AUTO_GC_AGE_MS * 2),
      obj("old", "attachment", 6 * 1024 * 1024, NOW - AUTO_GC_AGE_MS - 1),
      obj("young", "attachment", 6 * 1024 * 1024, NOW - AUTO_GC_AGE_MS + 1)
    ]), NOW)
    expect(plan.ids).toEqual(["old"])
    expect(plan.worthIt).toBe(true)
  })

  it("мелкий остаток не гоняет по сети", () => {
    const plan = autoGcPlan(report([
      obj("old", "note", 100, NOW - AUTO_GC_AGE_MS - 1)
    ]), NOW)
    expect(plan.ids).toEqual(["old"])
    expect(plan.worthIt).toBe(false)
  })

  it("расписание: сутки после завершения, 15 минут после попытки", () => {
    expect(autoGcDue({ lastAttemptAt: 0, lastFinishedAt: 0 }, NOW))
      .toBe(true)
    expect(autoGcDue(
      { lastAttemptAt: NOW - 1, lastFinishedAt: NOW - AUTO_GC_DONE_MS },
      NOW)).toBe(false)
    expect(autoGcDue(
      { lastAttemptAt: NOW - AUTO_GC_RETRY_MS,
        lastFinishedAt: NOW - AUTO_GC_DONE_MS }, NOW)).toBe(true)
    expect(autoGcDue(
      { lastAttemptAt: 0, lastFinishedAt: NOW - AUTO_GC_DONE_MS + 1 },
      NOW)).toBe(false)
  })
})
