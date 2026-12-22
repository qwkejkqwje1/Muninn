import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import { expect, it } from "vitest"
import { remarkCallouts } from "./obsidian"

it("цитата с [!warning] получает класс и теряет пометку", () => {
  const html = renderToStaticMarkup(createElement(ReactMarkdown,
    { remarkPlugins: [remarkCallouts] }, "> [!warning] Не забыть"))
  expect(html).toContain("callout callout-warning")
  expect(html).toContain("Не забыть")
  expect(html).not.toContain("[!")
})
