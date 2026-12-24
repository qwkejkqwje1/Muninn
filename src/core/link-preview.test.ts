import { describe, expect, it } from "vitest"
import { isOnlyLink, noteLinks, safeToSend } from "./link-preview"

describe("ссылки заметки", () => {
  it("собирает без повторов и картинок", () => {
    expect(noteLinks(
      "![a](muninn-img:1) sim.ai и https://sim.ai, [тут](https://v0.app/x)"))
      .toEqual(["https://sim.ai", "https://v0.app/x"])
  })
  it("узнаёт заметку из одной ссылки", () => {
    expect(isOnlyLink(" <https://a.ru/x> \n")).toBe(true)
    expect(isOnlyLink("смотри https://a.ru")).toBe(false)
  })
  it("не отправляет адреса с секретами", () => {
    expect(safeToSend("https://a.ru/offer?id=1")).toBe(true)
    expect(safeToSend("https://a.ru/reset?reset_token=abc")).toBe(false)
    expect(safeToSend("https://a.ru/#access_token=abc")).toBe(false)
  })
})
