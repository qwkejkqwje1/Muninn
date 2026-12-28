import { describe, expect, it } from "vitest"
import { newNote } from "./models"
import { patchNoteById } from "./patch-note"

describe("patchNoteById (1.0.15, stale patch/undo)", () => {
  it("undo после pull не затирает чужую правку тела", () => {
    const note = { ...newNote("старое тело"), deleted: true }
    // pull принёс чужую правку тела, пока тост undo висел
    const current = [{ ...note, body: "чужая правка", updated: 5000 }]
    const next = patchNoteById(current, note.id, { deleted: false }, 6000)
    expect(next[0].body).toBe("чужая правка")
    expect(next[0].deleted).toBe(false)
    expect(next[0].updated).toBe(6000)
  })

  it("отсутствующая заметка не воскресает вставкой", () => {
    const note = newNote("x")
    const next = patchNoteById([], note.id, { deleted: false })
    expect(next).toEqual([])
  })

  it("функциональный update считается от текущей заметки", () => {
    const note = { ...newNote("x"), tags: ["a"] }
    const current = [{ ...note, tags: ["a", "чужая"] }]
    const next = patchNoteById(current, note.id,
      cur => ({ tags: [...cur.tags, "раздел"] }), 7000)
    expect(next[0].tags).toEqual(["a", "чужая", "раздел"])
  })

  it("метаданные бампят updated", () => {
    const note = { ...newNote("x"), updated: 1000 }
    const next = patchNoteById([note], note.id, { pinned: true }, 2000)
    expect(next[0].updated).toBe(2000)
  })
})
