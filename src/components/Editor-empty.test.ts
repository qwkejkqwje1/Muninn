import { describe, expect, it } from "vitest"

import type { Note } from "../core/models"
import { isEmpty } from "./Editor"

function note(part: Partial<Note>): Note {
  return {
    id: "n1", title: "", body: "", images: [], ...part
  } as Note
}

describe("isEmpty редактора (аудит 0.6.60, п.1)", () => {
  it("новая заметка только с файлом не пустая и не теряется", () => {
    expect(isEmpty(note({
      files: [{ id: "f1", name: "a.pdf" } as NonNullable<Note["files"]>[number]]
    }))).toBe(false)
  })

  it("совсем пустая заметка по-прежнему пустая", () => {
    expect(isEmpty(note({}))).toBe(true)
    expect(isEmpty(note({ files: [] }))).toBe(true)
  })

  it("заметка с картинкой или текстом не пустая", () => {
    expect(isEmpty(note({ body: "текст" }))).toBe(false)
    expect(isEmpty(note({
      images: [{ id: "i1", name: "a.png" } as Note["images"][number]]
    }))).toBe(false)
  })
})
