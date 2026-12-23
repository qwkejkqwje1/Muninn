import { describe, expect, it } from "vitest"
import { matchesSearch, matchSnippet, parseSearch } from "./search"

const note = {
  title: "Поездка",
  body: "# План\n\n- [ ] Купить ёлку <!-- id -->",
  folder: "Дом/Праздники",
  tags: ["отпуск"]
}
const found = (q: string) => matchesSearch(note, parseSearch(q))

describe("поиск Ctrl+K", () => {
  it("ищет по всему тексту, ё равно е", () => {
    expect(found("елку поездка")).toBe(true)
    expect(found("самолёт")).toBe(false)
  })
  it("фильтрует по #тегу и в:папке", () => {
    expect(found("#отп в:праздники")).toBe(true)
    expect(found("#работа")).toBe(false)
    expect(found("в:архив елку")).toBe(false)
  })
  it("показывает найденную строку без разметки", () => {
    expect(matchSnippet(note, parseSearch("елку"))).toBe("Купить ёлку")
    expect(matchSnippet(note, parseSearch("поездка"))).toBe("")
  })
})
