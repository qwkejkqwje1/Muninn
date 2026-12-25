// Эталон — прежний разбор полным markdown-парсером.
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"
import { describe, expect, it } from "vitest"
import { extractHashtags } from "./tags"

function reference(markdown: string): string[] {
  const found = new Set<string>()
  const skip = /^(code|inlineCode|html|link|linkReference|image|imageReference|definition)$/
  const visit = (node: any) => {
    if (skip.test(node.type)) return
    if (node.type === "text") {
      for (const m of node.value.matchAll(
        /(^|[\s([{"'«])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu)) {
        if (!/^([a-f0-9]{3,4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(m[2]))
          found.add(m[2].toLowerCase())
      }
    }
    node.children?.forEach(visit)
  }
  visit(fromMarkdown(markdown, {
    extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()]
  }))
  return [...found].sort()
}

const scan = (text: string) => extractHashtags(text).sort()

const cases = [
  "#дом и #работа/проект, (#скобки) «#кавычки» a#нет #fff #2026",
  "```\n#код\n```\n#да", "~~~js\n#код\n~~~", "> ```\n> #код\n> ```\n#да",
  "- пункт\n\n  ```\n  #код\n  ```\n- #да", "```\n#без-конца",
  "текст\n\n    #код-отступом\n\n#да", "- а\n\n    #в-списке",
  "`#код` и ``a ` #тоже`` #да", "незакрытый ` #да", "`a`#да",
  "[#нет](https://a.ru) ![#нет](x.png) #да", "[#да] [#да](не ссылка)",
  "[#нет][r]\n\n[r]: https://a.ru/#x", "<https://a.ru/#x> https://a.ru/(#нет)",
  "<span title=\"#нет\">#да</span>", "<!-- #нет -->\n#да",
  "<div>\n#нет\n</div>\n\n#да", "&num;да и \\#тоже",
  "**#да** _#тоже_ ~~#и~~ *#без-пары", "# Заголовок #да\n## #тоже",
  "- [ ] #задача\n- [x] готово #два\n1. #три", "> #цитата\n> ещё",
  "| #шапка | б |\n|---|---|\n|#ячейка| x |", "snake_#нет #да_нет",
  "[[Вики #да]]", "сноска[^1]\n\n[^1]: #да"
]

// Детерминированный генератор: падение воспроизводится по номеру.
const tokens = [
  "#тег", "#а/б", "слово", " ", " ", " ", "\n", "\n\n", "`", "```", "[", "]",
  "(", ")", "![", "https://a.ru/x", "**", "_", "- ", "> ", "    ", "# ",
  "<b>", "</b>", "<!--", "-->", "\\", "&num;", "«", "\"", ".", "|"
]
function random(seed: number) {
  let state = seed
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  return Array.from({ length: 3 + Math.floor(next() * 20) },
    () => tokens[Math.floor(next() * tokens.length)]).join("")
}

// Заметки, как их пишут люди: целые конструкции, а не обломки.
const lines = [
  "обычный текст #идея", "## Раздел #план", "- [ ] купить #дом",
  "- пункт с `#кодом` внутри", "> цитата #цит", "```", "#внутри",
  "ссылка [на #сайт](https://a.ru/#x) и #после", "https://a.ru/page#frag",
  "**важно** #срочно, _#курсив_", "", "", "    отступ #код",
  "![фото](muninn-img:1) #фото", "<!-- id:1 -->", "1. шаг #раз"
]
function note(seed: number) {
  let state = seed
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  return Array.from({ length: 1 + Math.floor(next() * 10) },
    () => lines[Math.floor(next() * lines.length)]).join("\n")
}

describe("хештеги без markdown-парсера", () => {
  it.each(cases)("совпадает с парсером: %j", text => {
    expect(scan(text)).toEqual(reference(text))
  })

  it("совпадает на 3000 правдоподобных заметках", () => {
    const wrong = []
    for (let seed = 1; seed <= 3000; seed++) {
      const text = note(seed * 7919)
      if (scan(text).join() !== reference(text).join()) wrong.push(text)
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it("на случайной мешанине расходится редко", () => {
    let wrong = 0
    for (let seed = 1; seed <= 3000; seed++) {
      const text = random(seed * 104729)
      if (scan(text).join() !== reference(text).join()) wrong++
    }
    expect(wrong).toBeLessThan(90)
  })
})
