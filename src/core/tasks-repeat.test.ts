import { describe, expect, it } from "vitest"
import {
  nextRepeatDate,
  tasksFromNote,
  toggleTask,
  updateTask
} from "./tasks"

describe("recurring tasks and inline updateTask", () => {
  it("parses repeat rules in English and Russian", () => {
    const note = {
      id: "n1",
      body: [
        "- [ ] Зарядка 📅 2026-12-20 🔁 daily",
        "- [ ] Стендап 🔁 по будням",
        "- [ ] Отчёт ⏫ 📅 2026-12-25 🔁 каждую неделю",
        "- [ ] Оплата 🔁 monthly"
      ].join("\n")
    }
    const list = tasksFromNote(note)
    expect(list.map(t => t.repeat)).toEqual([
      "daily",
      "weekdays",
      "weekly",
      "monthly"
    ])
    expect(list[0].title).toBe("Зарядка")
    expect(list[2].priority).toBe(2)
  })

  it("computes next repeat dates including weekdays and month-end clamp", () => {
    expect(nextRepeatDate("2026-12-20", "daily")).toBe("2026-12-21")
    // 2026-12-18 is Friday -> next weekday is Monday 2026-12-21
    expect(nextRepeatDate("2026-12-18", "weekdays")).toBe("2026-12-21")
    expect(nextRepeatDate("2026-12-20", "weekly")).toBe("2026-12-27")
    // 2026-01-31 + 1 month -> 2026-02-28
    expect(nextRepeatDate("2026-01-31", "monthly")).toBe("2026-02-28")
  })

  it("spawns next occurrence when completing a recurring task", () => {
    const id = "11111111-1111-4111-8111-111111111111"
    const note = {
      id: "n1",
      body: `- [ ] Зарядка ⏫ 📅 2026-12-20 🔁 weekly <!-- muninn-task:${id} -->`
    }
    const nextBody = toggleTask(note, id, "2026-12-20")
    const parsed = tasksFromNote({ id: "n1", body: nextBody })
    expect(parsed).toHaveLength(2)
    expect(parsed[0].done).toBe(true)
    expect(parsed[1].done).toBe(false)
    expect(parsed[1].due).toBe("2026-12-27")
    expect(parsed[1].repeat).toBe("weekly")
    expect(parsed[1].priority).toBe(2)
  })

  it("updates task title, due, priority, and repeat while preserving UUID marker", () => {
    const id = "22222222-2222-4222-8222-222222222222"
    const note = {
      id: "n1",
      body: `- [ ] Старый текст 📅 2026-12-20 <!-- muninn-task:${id} -->`
    }
    const updated = updateTask(note, id, {
      title: "Новый текст",
      due: "2026-12-30",
      priority: 3,
      repeat: "monthly"
    })
    expect(updated).toContain(`<!-- muninn-task:${id} -->`)
    const [task] = tasksFromNote({ id: "n1", body: updated })
    expect(task.id).toBe(id)
    expect(task.title).toBe("Новый текст")
    expect(task.due).toBe("2026-12-30")
    expect(task.priority).toBe(3)
    expect(task.repeat).toBe("monthly")
  })
})
