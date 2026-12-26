import { describe, expect, it } from "vitest"
import {
  parseProperties, propertyColumns, serializeProperties, setProperty
} from "./properties"
import { mergeFields } from "./merge"
import { newNote } from "./models"

describe("свойства frontmatter", () => {
  it("старая заметка без свойств открывается как раньше", () => {
    const body = "# Заголовок\n\nтекст"
    const parsed = parseProperties(body)
    expect(parsed.hasFrontmatter).toBe(false)
    expect(parsed.rest).toBe(body)
    expect(parsed.values).toEqual({})
  })

  it("разбирает скаляры, списки и кавычки Obsidian", () => {
    const body = "---\nстатус: в работе\nоценка: 5\n" +
      "теги-свойства: [дом, \"срочно: да\"]\nавторы:\n  - Анна\n  - Борис\n" +
      "---\n\nТело заметки"
    const parsed = parseProperties(body)
    expect(parsed.values["статус"]).toBe("в работе")
    expect(parsed.values["оценка"]).toBe("5")
    expect(parsed.values["теги-свойства"]).toEqual(["дом", "срочно: да"])
    expect(parsed.values["авторы"]).toEqual(["Анна", "Борис"])
    expect(parsed.rest).toBe("Тело заметки")
  })

  it("round-trip: правка свойства не трогает тело и чужие ключи", () => {
    const body = "---\nстатус: черновик\nсвоё: значение\n---\n\nТекст\nещё"
    const next = setProperty(body, "статус", "готово")
    const parsed = parseProperties(next)
    expect(parsed.values).toEqual({ "статус": "готово", "своё": "значение" })
    expect(parsed.rest).toBe("Текст\nещё")
    const removed = setProperty(next, "статус", null)
    expect(parseProperties(removed).values).toEqual({ "своё": "значение" })
    const bare = setProperty(removed, "своё", null)
    expect(bare).toBe("Текст\nещё")
  })

  it("добавляет frontmatter заметке без него", () => {
    const next = setProperty("Просто текст", "статус", "готово")
    expect(next.startsWith("---\nстатус: готово\n---")).toBe(true)
    expect(parseProperties(next).rest).toBe("Просто текст")
  })

  it("слияние: свойство с одного устройства и текст с другого не теряются", () => {
    const base = { ...newNote(), body: "---\nстатус: черновик\n---\n\nТекст" }
    const mine = { ...base, body: setProperty(base.body, "статус", "готово") }
    const theirs = { ...base, body: base.body.replace("Текст", "Текст и ещё") }
    const merged = mergeFields(base, mine, theirs)
    expect(merged).not.toBeNull()
    const parsed = parseProperties(merged!.body)
    expect(parsed.values["статус"]).toBe("готово")
    expect(parsed.rest).toContain("Текст и ещё")
  })

  it("колонки таблицы — частые ключи первыми", () => {
    const bodies = [
      serializeProperties({ "статус": "а", "оценка": "1" }, "x"),
      serializeProperties({ "статус": "б" }, "y"),
      "без свойств"
    ]
    expect(propertyColumns(bodies)).toEqual(["статус", "оценка"])
  })
})
