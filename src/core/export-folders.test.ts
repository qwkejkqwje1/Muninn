import { describe, expect, it } from "vitest"
import { unzipSync } from "fflate"
import { buildObsidianZip } from "./portable"
import { newNote, emptyVault } from "./models"

describe("экспорт в Obsidian: папки", () => {
  it("сохраняет вложенность и пустые папки", () => {
    const vault = emptyVault()
    const note = newNote("текст")
    note.title = "Задача"
    note.folder = "Работа/Проекты"
    vault.notes.push(note)
    vault.folders.push({ path: "Идеи/Черновики" })

    const names = Object.keys(unzipSync(buildObsidianZip(vault)))
    expect(names).toContain("Работа/Проекты/Задача.md")
    expect(names.some(n => n.startsWith("Работа_"))).toBe(false)
    expect(names).toContain("Идеи/Черновики/")
  })
})
