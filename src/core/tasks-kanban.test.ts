import { describe, expect, it } from "vitest"
import { mergeText } from "./merge-text"
import {
  groupTasks, kanbanDrop, taskReminderText, tasksFromNote, toggleTask,
  type Task
} from "./tasks"

const TODAY = "2026-12-27"
const task = (patch: Partial<Task>): Task => ({
  id: "t1", noteId: "n1", line: 0, title: "Дело", done: false,
  priority: 0, ...patch
})

describe("канбан: перетаскивание карточек", () => {
  it("колонка задаёт срок, «Просрочено» целью не бывает", () => {
    expect(kanbanDrop(task({}), "today", TODAY))
      .toEqual({ patch: { due: TODAY } })
    expect(kanbanDrop(task({}), "planned", TODAY))
      .toEqual({ patch: { due: "2026-12-28" } })
    expect(kanbanDrop(task({ due: "2027-01-10" }), "planned", TODAY))
      .toEqual({})
    expect(kanbanDrop(task({ due: TODAY }), "none", TODAY))
      .toEqual({ patch: { due: null } })
    expect(kanbanDrop(task({}), "overdue", TODAY)).toEqual({})
  })

  it("выполнено и обратно: отметка не теряется", () => {
    expect(kanbanDrop(task({}), "done", TODAY)).toEqual({ toggle: true })
    expect(kanbanDrop(task({ done: true }), "done", TODAY)).toEqual({})
    expect(kanbanDrop(task({ done: true }), "today", TODAY))
      .toEqual({ patch: { due: TODAY }, toggle: true })
  })
})

describe("напоминание о задачах при открытии", () => {
  it("считает просроченные и сегодняшние, пустое — молчит", () => {
    const groups = groupTasks([
      task({ id: "a", due: "2026-12-20" }),
      task({ id: "b", due: TODAY }),
      task({ id: "c", due: TODAY, done: true }),
      task({ id: "d" })
    ], TODAY)
    expect(taskReminderText(groups))
      .toBe("Задачи — просрочено: 1, на сегодня: 1")
    expect(taskReminderText(groupTasks([task({})], TODAY))).toBeNull()
  })
})

describe("слияние отметок задач между устройствами", () => {
  const base = [
    "- [ ] Первая <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->",
    "- [ ] Вторая <!-- muninn-task:22222222-2222-4222-8222-222222222222 -->",
    "обычный текст"
  ].join("\n")

  it("разные задачи, отмеченные на двух устройствах, обе сохраняются", () => {
    const note = { id: "n1", body: base }
    const [first, second] = tasksFromNote(note)
    const local = toggleTask(note, first.id, TODAY)
    const remote = toggleTask(note, second.id, TODAY)
    const merged = mergeText(base, local, remote)
    expect(merged).not.toBeNull()
    expect(tasksFromNote({ id: "n1", body: merged! })
      .map(t => t.done)).toEqual([true, true])
    // Симметрично: порядок устройств не важен.
    expect(mergeText(base, remote, local)).toBe(merged)
  })

  it("отметка и правка соседней строки не конфликтуют", () => {
    const note = { id: "n1", body: base }
    const [first] = tasksFromNote(note)
    const local = toggleTask(note, first.id, TODAY)
    const remote = base.replace("обычный текст", "обычный текст, дополнено")
    const merged = mergeText(base, local, remote)
    expect(merged).toContain("- [x] Первая")
    expect(merged).toContain("дополнено")
  })
})
