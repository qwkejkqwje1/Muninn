import { describe, expect, it } from "vitest"
import { sanitizeInboxData } from "./inbox-crypto"
import { noteSchema, newNote } from "./models"

describe("1.0.18 D: sealed inbox payload sanitization", () => {
  it("clamps long title/folder/tags to note schema limits", () => {
    const data = sanitizeInboxData({
      title: "x".repeat(500),
      body: "hello",
      folder: "f".repeat(200),
      tags: ["t".repeat(200), 42, "ok"],
      kind: "task"
    })
    expect(data.title).toHaveLength(300)
    expect(data.folder).toHaveLength(100)
    expect(data.tags).toEqual(["t".repeat(100), "ok"])
    const note = newNote(data.body)
    note.title = data.title ?? ""
    note.folder = data.folder ?? "Входящие"
    note.tags = data.tags ?? []
    expect(noteSchema.safeParse(note).success).toBe(true)
  })

  it("drops wrong types instead of breaking sync", () => {
    const data = sanitizeInboxData({
      title: 123,
      body: null,
      folder: ["x"],
      tags: "not-an-array",
      kind: "evil"
    })
    expect(data).toEqual({
      title: undefined,
      body: "",
      folder: undefined,
      tags: undefined,
      kind: undefined
    })
    expect(sanitizeInboxData(null).body).toBe("")
    expect(sanitizeInboxData("junk").body).toBe("")
  })
})
