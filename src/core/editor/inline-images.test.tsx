import { describe, expect, it } from "vitest"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  imageIdFromSrc, imageMarkdown, inlineImageIds,
  markersToObsidian, muninnUrlTransform
} from "./inline-images"
import { remarkWikiLinks, wikiTitleFromHref } from "./remark-wiki"

const ID = "3f2b8c1e-7a4d-4e1b-9c55-0a1b2c3d4e5f"

describe("картинки внутри текста", () => {
  it("маркер собирается и разбирается обратно", () => {
    const md = imageMarkdown({ id: ID, name: "скрин [1].png" })
    expect(md).toBe(`![скрин  1](muninn-img:${ID})`)
    expect(inlineImageIds("до " + md + " после")).toEqual([ID])
    expect(imageIdFromSrc("muninn-img:" + ID)).toBe(ID)
    expect(imageIdFromSrc("muninn-img:../../etc")).toBeNull()
    expect(imageIdFromSrc("https://x.y/a.png")).toBeNull()
  })

  it("экспорт в Obsidian ставит картинку на место и не дублирует", () => {
    const { body, used } = markersToObsidian(
      `текст ![a](muninn-img:${ID}) конец`, id => id === ID ? `${ID}.webp` : null)
    expect(body).toBe(`текст ![[Attachments/${ID}.webp]] конец`)
    expect(used.has(ID)).toBe(true)
  })

  it("маркер удалённой картинки остаётся как есть", () => {
    const text = `![a](muninn-img:${ID})`
    expect(markersToObsidian(text, () => null).body).toBe(text)
  })
})

describe("предпросмотр не вырезает внутренние схемы", () => {
  it("wiki-ссылка и картинка доходят до компонентов", () => {
    const seen: Record<string, string | undefined> = {}
    renderToStaticMarkup(
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkWikiLinks]}
        urlTransform={muninnUrlTransform}
        components={{
          a: ({ href }) => { seen.a = wikiTitleFromHref(href) ?? undefined; return <b /> },
          img: ({ src }) => { seen.img = src; return <i /> }
        }}
      >
        {`[[Заметка]] ![x](muninn-img:${ID})`}
      </ReactMarkdown>)
    expect(seen.a).toBe("Заметка")
    expect(seen.img).toBe("muninn-img:" + ID)
  })

  it("опасные схемы по-прежнему вырезаются", () => {
    expect(muninnUrlTransform("javascript:alert(1)")).toBe("")
    expect(muninnUrlTransform("https://example.com")).toBe("https://example.com")
  })
})
