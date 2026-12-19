import { describe, expect, it } from "vitest"
import { parseQuick, buildCapture } from "./quick-parse"
const NOW = new Date("2026-12-19T12:00:00")
describe("quick parse", () => {
  it("dates", () => {
    expect(parseQuick("позвонить завтра", NOW).due).toBe("2026-12-20")
    expect(parseQuick("отчёт в понедельник", NOW).due).toBe("2026-12-21")
    expect(parseQuick("сдать до 25.12", NOW).due).toBe("2026-12-25")
    expect(parseQuick("встреча 31.02", NOW).due).toBeUndefined()
  })
  it("folder tags priority", () => {
    const p = parseQuick("купить молоко завтра @Дом #покупки !!", NOW)
    expect(p).toMatchObject({ text: "купить молоко", folder: "Дом", priority: 2 })
    expect(p.tags).toContain("покупки")
  })
  it("task capture", () => {
    const c = buildCapture("task", "Купить молоко завтра @Дом !!", NOW)!
    expect(c.body).toBe("- [ ] Купить молоко 🔼 📅 2026-12-20")
  })
})
