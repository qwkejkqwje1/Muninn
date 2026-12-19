import { describe, expect, it } from "vitest"
import {
  MAX_VERSIONS, SETTLE_MS, historyObjectIds, nextHistory,
  sanitizeHistory, type VersionEntry
} from "./history"
import { diffLines, diffStats } from "./diff"

const entry = (n: number, at: number, refs: string[] = []): VersionEntry =>
  ({ objectId: "o" + n, hash: "h" + n, at, refs })

const NOW = 10 * 24 * 3600 * 1000

describe("история версий: что сохранять", () => {
  it("устоявшуюся версию сохраняет", () => {
    const list = nextHistory(undefined, entry(1, NOW - SETTLE_MS - 1), NOW)
    expect(list.map(e => e.objectId)).toEqual(["o1"])
  })

  it("промежуточную версию внутри всплеска правок отбрасывает", () => {
    expect(nextHistory(undefined, entry(1, NOW - 1000), NOW)).toEqual([])
  })

  it("раз в SETTLE_MS внутри долгой сессии оставляет контрольную точку", () => {
    // первая запись в историю сделана в момент NOW
    let list = nextHistory([], entry(1, NOW - 3 * SETTLE_MS), NOW)
    expect(list).toHaveLength(1)

    // через секунду — всплеск правок, версия не устоялась: мимо
    const soon = nextHistory(list, entry(2, NOW + 1000), NOW + 2000)
    expect(soon).toHaveLength(1)

    // через 10 минут сессия всё ещё идёт: остаётся контрольная точка
    const later = nextHistory(
      list, entry(3, NOW + SETTLE_MS + 1), NOW + SETTLE_MS + 5)
    expect(later.map(e => e.objectId)).toEqual(["o1", "o3"])
  })

  it("принудительная точка сохраняется всегда (откат обратим)", () => {
    const list = nextHistory([], entry(1, NOW - 5), NOW, true)
    expect(list).toHaveLength(1)
  })

  it("не дублирует одну и ту же версию", () => {
    const e = entry(1, NOW - SETTLE_MS * 2)
    const list = nextHistory(nextHistory([], e, NOW), e, NOW)
    expect(list).toHaveLength(1)
  })

  it("держит не больше MAX_VERSIONS, вытесняя старые", () => {
    let list: VersionEntry[] = []
    for (let i = 0; i < MAX_VERSIONS + 5; i++) {
      list = nextHistory(list, entry(i, i * 1000), NOW, true)
    }
    expect(list).toHaveLength(MAX_VERSIONS)
    expect(list[0].objectId).toBe("o5")
  })

  it("historyObjectIds возвращает версии и их вложения", () => {
    const ids = historyObjectIds({ n: [entry(1, 0, ["a", "b"])] })
    expect(ids).toEqual(["o1", "a", "b"])
  })

  it("sanitizeHistory выбрасывает мусор и чужие заметки", () => {
    const result = sanitizeHistory({
      n1: [entry(1, 1), { objectId: 5 }],
      gone: [entry(2, 2)],
      n2: "не список"
    }, new Set(["n1", "n2"]))
    expect(Object.keys(result)).toEqual(["n1"])
    expect(result.n1).toHaveLength(1)
  })
})

describe("построчное сравнение", () => {
  it("находит добавленные и удалённые строки", () => {
    const lines = diffLines("a\nb\nc", "a\nB\nc\nd")
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1 })
    expect(lines.filter(l => l.type === "same").map(l => l.text))
      .toEqual(["a", "c"])
  })

  it("одинаковые тексты — без изменений", () => {
    expect(diffStats(diffLines("x\ny", "x\ny"))).toEqual({ added: 0, removed: 0 })
  })

  it("пустой текст против текста", () => {
    expect(diffStats(diffLines("", "строка"))).toEqual({ added: 1, removed: 1 })
  })

  it("огромные тексты не зависают", () => {
    const big = Array.from({ length: 5000 }, (_, i) => "l" + i).join("\n")
    const t = Date.now()
    diffLines(big, big + "\nконец")
    expect(Date.now() - t).toBeLessThan(500)
  })
})
