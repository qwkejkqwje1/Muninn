import { describe, expect, it } from "vitest"
import { groupTasks, tasksFromNote } from "./tasks"

const note = (body: string) => ({ id: "n", body })

describe("сроки и приоритет задач", () => {
  it("читает формат Obsidian Tasks и очищает заголовок", () => {
    const [t] = tasksFromNote(note("- [ ] Купить молоко ⏫ 📅 2026-12-20"))
    expect(t.title).toBe("Купить молоко")
    expect(t.due).toBe("2026-12-20")
    expect(t.priority).toBe(2)
  })

  it("понимает dataview-запись due::", () => {
    const [t] = tasksFromNote(note("- [ ] Отчёт due:: 2027-01-05"))
    expect(t.due).toBe("2027-01-05")
    expect(t.title).toBe("Отчёт")
  })

  it("задача без токенов не меняется", () => {
    const [t] = tasksFromNote(note("- [x] Простая задача"))
    expect(t).toMatchObject({ title: "Простая задача", done: true, priority: 0 })
    expect(t.due).toBeUndefined()
  })

  it("группирует по срокам, высокий приоритет выше", () => {
    const tasks = tasksFromNote(note([
      "- [ ] просрочена 📅 2026-12-10",
      "- [ ] сегодня 📅 2026-12-19",
      "- [ ] завтра 📅 2026-12-20",
      "- [ ] важная завтра 🔺 📅 2026-12-21",
      "- [ ] через неделю 📅 2026-12-26",
      "- [ ] потом 📅 2027-03-01",
      "- [ ] без срока",
      "- [x] готово 📅 2026-12-19"
    ].join("\n")))
    const g = groupTasks(tasks, "2026-12-19")
    expect(g.overdue.map(t => t.title)).toEqual(["просрочена"])
    expect(g.today.map(t => t.title)).toEqual(["сегодня"])
    expect(g.soon.map(t => t.title)).toEqual(["важная завтра", "завтра", "через неделю"])
    expect(g.later.map(t => t.title)).toEqual(["потом"])
    expect(g.none.map(t => t.title)).toEqual(["без срока"])
  })
})
