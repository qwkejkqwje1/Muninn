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

describe("экспорт в Obsidian: превращённая папка (1.0.12)", () => {
  it("заметка уезжает во Входящие с меткой, а не в папку", async () => {
    const { convertFolderToSection } =
      await import("./organization/sections")
    const vault = emptyVault()
    const note = newNote("текст")
    note.title = "Игра"
    note.folder = "Игры"
    vault.notes.push(note)
    const converted = convertFolderToSection(vault, "Игры")
    const names = Object.keys(unzipSync(buildObsidianZip(converted)))
    expect(names).toContain("Входящие/Игра.md")
    expect(names.some(n => n.startsWith("Игры/"))).toBe(false)
    const md = new TextDecoder().decode(
      unzipSync(buildObsidianZip(converted))["Входящие/Игра.md"])
    expect(md).toContain('"Игры"')
  })
})
