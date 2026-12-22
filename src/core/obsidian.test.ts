import { expect, it } from "vitest"
import { hasMention, linkMention } from "./obsidian"

it("находит только простые упоминания и связывает одно", () => {
  expect(hasMention("см. [[Борщ]] и `борщ`, борщевик", "Борщ")).toBe(false)
  expect(linkMention("[[Борщ]]: мой борщ и борщ", "Борщ"))
    .toBe("[[Борщ]]: мой [[Борщ|борщ]] и борщ")
})

it("не трогает код, URL, markdown-ссылки и середину слов", () => {
  const body = "```\nБорщ\n```\nhttps://example.com/Борщ [x](https://e.com) борщевик"
  expect(hasMention(body, "Борщ")).toBe(false)
  expect(linkMention(body, "Борщ")).toBe(body)
  expect(hasMention("про C++ и c++x", "C++")).toBe(true)
  expect(linkMention("про C++", "C++")).toBe("про [[C++]]")
})
