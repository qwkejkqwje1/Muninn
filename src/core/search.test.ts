import { describe, expect, it } from "vitest"
import { matchesSearch, matchSnippet, parseSearch, snippetParts } from "./search"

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

describe("единый движок 0.8", () => {
  const withOcr = {
    ...note,
    images: [{ ocr: "чек из магазина Ёлочка" }],
    color: "amber"
  }
  const foundOcr = (q: string) => matchesSearch(withOcr, parseSearch(q))

  it("ищет по OCR-тексту картинок и ё=е в нём", () => {
    expect(foundOcr("елочка")).toBe(true)
    expect(foundOcr("магазина")).toBe(true)
  })
  it("прощает опечатки: 1 правка от 4 букв, 2 от 7", () => {
    expect(found("поездкаа")).toBe(true)
    expect(found("паездка")).toBe(true)
    expect(found("самолет")).toBe(false)
    expect(found("кот")).toBe(false)
  })
  it("операторы has:/is:/color: работают в том же движке", () => {
    expect(foundOcr("has:image color:amber")).toBe(true)
    expect(foundOcr("has:link")).toBe(false)
    expect(found("has:task")).toBe(true)
    expect(matchesSearch(
      { title: "", body: "", folder: "", tags: [] },
      parseSearch("is:inbox"))).toBe(true)
  })
  it("подсветка сниппета помечает совпадение и опечатку", () => {
    const parts = snippetParts(note, parseSearch("елку"))
    expect(parts.some(p => p.hit && p.text === "ёлку")).toBe(true)
    const typo = snippetParts(note, parseSearch("купит"))
    expect(typo.some(p => p.hit)).toBe(true)
  })
})
