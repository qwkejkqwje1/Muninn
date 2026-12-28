import { describe, expect, it } from "vitest"
import { newNote, type Note } from "./models"
import {
  buildSectionList,
  isInboxNote,
  noteMatchesQuery,
  noteMatchesSection,
  parseSearchQuery
} from "./navigation"

function makeNote(overrides: Partial<Note>): Note {
  return { ...newNote(), ...overrides }
}

describe("buildSectionList (unified sections)", () => {
  it("merges folders and nested hashtags without duplicates and counts inbox", () => {
    const notes = [
      makeNote({ folder: "Входящие", tags: [] }),
      makeNote({ folder: "Работа", tags: ["работа/клиенты"] }),
      makeNote({ folder: "Входящие", tags: ["дизайн", "идеи"] }),
      makeNote({ folder: "Дизайн", tags: [] })
    ]

    const { sections, inboxCount } = buildSectionList(notes, [], ["идеи"])
    expect(inboxCount).toBe(1)
    // Закреплённый раздел «идеи» идёт первым
    expect(sections[0].name.toLowerCase()).toBe("идеи")
    expect(sections[0].pinned).toBe(true)

    // «Дизайн» объединяет папку и тег (2 уникальные заметки, без дубля)
    const design = sections.find(s => s.path.toLowerCase() === "дизайн")
    expect(design?.count).toBe(2)

    // «Работа» включает вложенный «клиенты»
    const clients = sections.find(s => s.path.toLowerCase() === "работа/клиенты")
    expect(clients?.depth).toBe(1)
    expect(clients?.count).toBe(1)
  })

  it("matches notes by folder or nested tag", () => {
    const n = makeNote({ folder: "Входящие", tags: ["работа/клиенты"] })
    expect(isInboxNote(n)).toBe(false)
    expect(noteMatchesSection(n, "Работа")).toBe(true)
    expect(noteMatchesSection(n, "работа/клиенты")).toBe(true)
    expect(noteMatchesSection(n, "дизайн")).toBe(false)
  })
})

describe("parseSearchQuery & noteMatchesQuery", () => {
  it("supports has:link, has:task, color:, #tag and free text together", () => {
    const parsed = parseSearchQuery("has:link has:task color:amber #работа релиз")
    expect(parsed.hasLink).toBe(true)
    expect(parsed.hasTask).toBe(true)
    expect(parsed.color).toBe("amber")
    expect(parsed.tags).toEqual(["работа"])
    expect(parsed.words).toEqual(["релиз"])

    const good = makeNote({
      title: "Релиз v2",
      body: "- [ ] проверить https://example.com",
      color: "amber",
      tags: ["работа/релизы"]
    })
    const bad = makeNote({
      title: "Релиз v2",
      body: "без ссылки",
      color: "amber",
      tags: ["работа"]
    })

    expect(noteMatchesQuery(good, parsed)).toBe(true)
    expect(noteMatchesQuery(bad, parsed)).toBe(false)
  })
})

describe("пустые разделы из реестра (1.0.12)", () => {
  it("пустой раздел виден со счётчиком 0, вложенный — с родителем", () => {
    const { sections } = buildSectionList([], [], [], ["Хобби/Вело"])
    expect(sections.map(s => [s.path, s.count, s.isFolder])).toEqual([
      ["Хобби", 0, false],
      ["Хобби/Вело", 0, false]
    ])
  })
})
