import { describe, expect, it } from "vitest"
import { newNote, noteTitle, type Note } from "./models"
import {
  formatNoteDateTime,
  formatRelativeDate,
  noteExcerpt,
  noteExcerptSegments,
  noteTaskProgress,
  noteTitleSegments,
  sortNotes
} from "./note-display"

function makeNote(overrides: Partial<Note>): Note {
  return {
    ...newNote(),
    ...overrides
  }
}

describe("sortNotes", () => {
  it("sorts by created desc with pinned first by default", () => {
    const a = makeNote({ id: "a", title: "Old", created: 1000, updated: 5000, pinned: false })
    const b = makeNote({ id: "b", title: "New", created: 3000, updated: 3000, pinned: false })
    const c = makeNote({ id: "c", title: "Pinned old", created: 500, updated: 500, pinned: true })

    const result = sortNotes([a, b, c], { field: "created", dir: "desc" })
    expect(result.map(n => n.id)).toEqual(["c", "b", "a"])
  })

  it("sorts by created asc when requested", () => {
    const a = makeNote({ id: "a", created: 3000, updated: 3000 })
    const b = makeNote({ id: "b", created: 1000, updated: 4000 })
    const c = makeNote({ id: "c", created: 2000, updated: 2000 })

    const result = sortNotes([a, b, c], {
      field: "created",
      dir: "asc",
      pinnedFirst: false
    })
    expect(result.map(n => n.id)).toEqual(["b", "c", "a"])
  })

  it("sorts by title numerically and case-insensitively", () => {
    const a = makeNote({ id: "a", title: "Заметка 10", created: 1 })
    const b = makeNote({ id: "b", title: "заметка 2", created: 2 })
    const c = makeNote({ id: "c", title: "Альфа", created: 3 })

    const result = sortNotes([a, b, c], {
      field: "title",
      dir: "asc",
      pinnedFirst: false
    })
    expect(result.map(n => n.id)).toEqual(["c", "b", "a"])
  })

  it("uses deterministic tie-breakers when timestamps are equal", () => {
    const a = makeNote({ id: "00000000-0000-4000-8000-000000000002", created: 1000, updated: 2000 })
    const b = makeNote({ id: "00000000-0000-4000-8000-000000000001", created: 1000, updated: 2000 })

    const r1 = sortNotes([a, b], { field: "updated", dir: "desc" })
    const r2 = sortNotes([b, a], { field: "updated", dir: "desc" })
    expect(r1.map(n => n.id)).toEqual(r2.map(n => n.id))
  })
})

describe("formatNoteDateTime", () => {
  it("includes date and time and omits current year in compact mode", () => {
    const now = new Date(2026, 11, 20, 15, 0)
    const sameYear = new Date(2026, 11, 19, 14, 5).getTime()
    const prevYear = new Date(2025, 4, 3, 9, 30).getTime()

    const s1 = formatNoteDateTime(sameYear, now, true)
    expect(s1).toContain("14:05")
    expect(s1).not.toContain("2026")

    const s2 = formatNoteDateTime(prevYear, now, true)
    expect(s2).toContain("09:30")
    expect(s2).toContain("2025")

    const s3 = formatNoteDateTime(sameYear, now, false)
    expect(s3).toContain("2026")
    expect(s3).toContain("14:05")
  })
})

describe("noteExcerpt", () => {
  it("strips markdown noise and inline image markers while formatting checklists", () => {
    const body = [
      "## План на день",
      "- [ ] Купить молоко <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->",
      "- [x] Прочитать [[Книга|Книгу]]",
      "![photo](muninn-img:abcd-1234)",
      "**Важно** и ==выделено=="
    ].join("\n")

    const text = noteExcerpt(body, 200)
    expect(text).toContain("План на день")
    expect(text).toContain("☐ Купить молоко")
    expect(text).toContain("☑ Прочитать Книгу")
    expect(text).not.toContain("muninn-img:")
    expect(text).not.toContain("muninn-task:")
    expect(text).not.toContain("**")
    expect(text).toContain("Важно и выделено")
  })

  it("strips muninn-img captions with and without ! and generic image alt", () => {
    const body = [
      "![image](muninn-img:67921b8c-1111-4111-8111-111111111111)",
      "[image](muninn-img:e7641731-2222-4222-8222-222222222222)",
      "![image](https://example.com/pic.png)",
      "![схема сети](https://example.com/net.png)",
      "Ссылка [статья](https://example.com/post) в тексте"
    ].join("\n")
    const text = noteExcerpt(body, 300)
    expect(text).not.toContain("muninn-img:")
    expect(text).not.toContain("67921b8c")
    expect(text).not.toContain("image")
    expect(text).toContain("схема сети")
    expect(text).toContain("Ссылка статья в тексте")
    expect(text).not.toContain("example.com")
  })

  it("noteTitle skips raw muninn-img first lines", () => {
    const note = makeNote({
      title: "",
      body: "![image](muninn-img:67921b8c-1111-4111-8111-111111111111)\nНастоящий заголовок"
    })
    expect(noteTitle(note)).toBe("Настоящий заголовок")
    const onlyImage = makeNote({
      title: "",
      body: "[image](muninn-img:e7641731-2222-4222-8222-222222222222)"
    })
    expect(noteTitle(onlyImage)).toBe("Без названия")
  })
})

describe("card preview link segments", () => {
  it("title that is a bare URL is one clickable segment with full href", () => {
    const url = "https://example.com/" + "segment/".repeat(12)
    const note = makeNote({ title: "", body: url + "\nтекст" })
    const segments = noteTitleSegments(note)
    expect(segments[0].type).toBe("link")
    if (segments[0].type === "link") {
      expect(segments[0].href).toBe(url)
      expect(segments[0].text.length).toBeLessThanOrEqual(70)
    }
  })

  it("explicit title with a domain without scheme is clickable", () => {
    const note = makeNote({ title: "Купить на example.ru/item/42", body: "" })
    const found = noteTitleSegments(note).filter(s => s.type === "link")
    expect(found).toEqual([
      {
        type: "link",
        text: "example.ru/item/42",
        href: "https://example.ru/item/42",
        bare: true
      }
    ])
  })

  it("excerpt segments keep markdown label links and bare domains", () => {
    const body = [
      "Читать [статью](https://example.com/post)",
      "зеркало www.example.org/page и example.net/about",
      "![image](muninn-img:67921b8c-1111-4111-8111-111111111111)"
    ].join("\n")
    const segments = noteExcerptSegments(body, 300)
    const found = segments.filter(s => s.type === "link")
    expect(found.map(s => [s.text, s.href])).toEqual([
      ["статью", "https://example.com/post"],
      ["www.example.org/page", "https://www.example.org/page"],
      ["example.net/about", "https://example.net/about"]
    ])
    expect(segments.map(s => s.text).join("")).not.toContain("muninn-img:")
  })

  it("excerpt truncation does not break a link href", () => {
    const url = "https://example.com/" + "x".repeat(120)
    const segments = noteExcerptSegments("Начало " + url, 40)
    const found = segments.filter(s => s.type === "link")
    expect(found).toHaveLength(1)
    if (found[0].type === "link") expect(found[0].href).toBe(url)
  })
})

describe("noteTaskProgress", () => {
  it("counts completed and total tasks in note body", () => {
    const note = makeNote({
      body: "- [ ] One\n- [x] Two\n- [X] Three\nplain line"
    })
    expect(noteTaskProgress(note)).toEqual({ done: 2, total: 3 })
  })
})

describe("formatRelativeDate", () => {
  const now = new Date(2026, 0, 1, 0, 30)
  const at = (...a: [number, number, number, number]) => new Date(...a).getTime()
  it("сегодня — время, вчера — словом, в том числе через Новый год", () => {
    expect(formatRelativeDate(at(2026, 0, 1, 0), now)).toBe("00:00")
    expect(formatRelativeDate(at(2025, 11, 31, 23), now)).toBe("вчера")
    expect(formatRelativeDate(at(2025, 11, 30, 23), now)).toContain("2025")
  })
})
