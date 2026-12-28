import { describe, expect, it } from "vitest"
import { deleteTask, tasksFromNote, toggleTask, updateTask } from "./tasks"

const id = "11111111-1111-1111-1111-111111111111"
const body = `- [ ] Полить #сложность/2 🔁 weekly <!-- muninn-task:${id} -->\n  - [ ] подзадача\n  описание\n- [ ] другое`
const note = (b: string) => ({ id: "n", body: b })

describe("сложность и блок задачи", () => {
  it("читает и меняет сложность", () => {
    expect(tasksFromNote(note(body))[0]).toMatchObject({ title: "Полить", difficulty: 2 })
    const next = updateTask(note(body), id, { difficulty: 3 })
    expect(tasksFromNote(note(next))[0].difficulty).toBe(3)
  })
  it("повтор встаёт после подзадач и не дублируется", () => {
    const once = toggleTask(note(body), id, "2026-12-28")
    expect(once.split("\n")[3]).toContain("every week")
    const again = toggleTask(note(toggleTask(note(once), id, "2026-12-28")), id, "2026-12-28")
    expect(again).toBe(once)
  })
  it("удаляет задачу вместе с подзадачами", () => {
    expect(deleteTask(note(body), id)).toBe("- [ ] другое")
  })
})
