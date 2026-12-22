import { describe, expect, it } from "vitest"
import { linkifyText, truncateSegments } from "./linkify"

function links(text: string) {
  return linkifyText(text).filter(s => s.type === "link")
}

describe("linkifyText", () => {
  it("linkifies bare https URLs and trims trailing punctuation", () => {
    const segments = linkifyText(
      "Смотри https://example.com/path?q=1, а потом (https://example.org/a)."
    )
    expect(links("https://example.com/path?q=1,")).toEqual([
      {
        type: "link",
        text: "https://example.com/path?q=1",
        href: "https://example.com/path?q=1",
        bare: true
      }
    ])
    const found = segments.filter(s => s.type === "link")
    expect(found.map(s => s.href)).toEqual([
      "https://example.com/path?q=1",
      "https://example.org/a"
    ])
    expect(segments.map(s => s.text).join("")).toBe(
      "Смотри https://example.com/path?q=1, а потом (https://example.org/a)."
    )
  })

  it("keeps balanced parentheses inside URLs", () => {
    expect(links("https://example.com/wiki/A_(b)")[0].href).toBe(
      "https://example.com/wiki/A_(b)"
    )
  })

  it("linkifies www and bare domains with known TLD", () => {
    const found = links(
      "www.example.com/page и example.ru/catalog?id=2 и sub.example.io"
    )
    expect(found.map(s => s.href)).toEqual([
      "https://www.example.com/page",
      "https://example.ru/catalog?id=2",
      "https://sub.example.io"
    ])
  })

  it("linkifies markdown links by their label", () => {
    const segments = linkifyText(
      "Читать [статью](https://example.com/post) и [сайт](example.ru/about)"
    )
    expect(segments.filter(s => s.type === "link")).toEqual([
      {
        type: "link",
        text: "статью",
        href: "https://example.com/post",
        bare: false
      },
      {
        type: "link",
        text: "сайт",
        href: "https://example.ru/about",
        bare: false
      }
    ])
  })

  it("does not linkify filenames, versions, dates or e-mail domains", () => {
    const text =
      "notes.md archive.zip script.js photo.png data.json версия 0.6.38 " +
      "дата 22.12.2026 почта user@example.com т.е. обычный текст"
    expect(links(text)).toEqual([])
  })

  it("does not linkify relative markdown links, images or wiki links", () => {
    expect(links("[файл](notes/page.md)")).toEqual([])
    expect(links("![alt](https://example.com/pic.png)")).toEqual([])
    expect(links("[[Заметка]]")).toEqual([])
  })

  it("truncateSegments keeps full href when the label is cut", () => {
    const url = "https://example.com/" + "a".repeat(100)
    const cut = truncateSegments(linkifyText(url), 70)
    expect(cut[0].type).toBe("link")
    if (cut[0].type === "link") {
      expect(cut[0].href).toBe(url)
      expect(cut[0].text.length).toBeLessThanOrEqual(70)
    }
    expect(cut[cut.length - 1]).toEqual({ type: "text", text: "…" })
  })
})
