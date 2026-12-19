import { parseWikiLinks } from "../links"

// Remark-плагин предпросмотра: [[Заголовок]] и [[Заголовок|подпись]]
// становятся ссылками с href вида muninn-wiki:<заголовок>. Компонент
// предпросмотра перехватывает такие href и открывает заметку внутри
// приложения; наружу ничего не уходит. Существование заметки плагин
// не знает — класс muninn-wiki-missing ставит рендер по индексу.

export const WIKI_HREF_PREFIX = "muninn-wiki:"

interface MarkdownNode {
  type: string
  value?: string
  url?: string
  title?: string | null
  data?: {
    hName?: string
    hProperties?: Record<string, unknown>
  }
  children?: MarkdownNode[]
}

const EXCLUDED = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "image",
  "linkReference",
  "imageReference",
  "definition"
])

export function remarkWikiLinks() {
  return (tree: MarkdownNode) => {
    function walk(parent: MarkdownNode) {
      if (!parent.children || EXCLUDED.has(parent.type)) return

      const output: MarkdownNode[] = []

      for (const child of parent.children) {
        if (child.type !== "text" || !child.value) {
          walk(child)
          output.push(child)
          continue
        }

        const text = child.value
        const links = parseWikiLinks(text)
        if (!links.length) {
          output.push(child)
          continue
        }

        let cursor = 0
        for (const link of links) {
          if (link.from > cursor) {
            output.push({
              type: "text",
              value: text.slice(cursor, link.from)
            })
          }
          output.push({
            type: "link",
            url: WIKI_HREF_PREFIX + encodeURIComponent(link.title),
            title: link.title,
            data: {
              hProperties: {
                className: ["muninn-wiki"]
              }
            },
            children: [{
              type: "text",
              value: link.alias || link.title
            }]
          })
          cursor = link.to
        }
        if (cursor < text.length) {
          output.push({
            type: "text",
            value: text.slice(cursor)
          })
        }
      }

      parent.children = output
    }

    walk(tree)
  }
}

export function wikiTitleFromHref(
  href: string | undefined
): string | null {
  if (!href || !href.startsWith(WIKI_HREF_PREFIX)) return null
  try {
    return decodeURIComponent(href.slice(WIKI_HREF_PREFIX.length))
  } catch {
    return null
  }
}
