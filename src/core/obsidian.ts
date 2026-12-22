export const CALLOUT = /^\[!(\w+)\]\s*/

type Node = { type: string; value?: string; children?: Node[]; data?: any }

// > [!warning] Текст  →  цитата с классом callout-warning.
export function remarkCallouts() {
  return function walk(node: Node) {
    if (node.type === "blockquote") {
      const text = node.children?.[0]?.children?.[0]
      const hit = text?.type === "text" ? CALLOUT.exec(text.value ?? "") : null
      if (hit) {
        text!.value = text!.value!.slice(hit[0].length)
        node.data = { hProperties: { className: "callout callout-" + hit[1].toLowerCase() } }
      }
    }
    node.children?.forEach(walk)
  }
}

// Название, встреченное простым текстом (не внутри ссылок и кода).
// Регулярку кэшируем: mentions в редакторе сканируют все заметки.
let mentionCache: { title: string; re: RegExp } | null = null
function mention(title: string) {
  if (mentionCache?.title === title) return mentionCache.re
  const safe = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const re = new RegExp(
    "(```[\\s\\S]*?```|`[^`\\n]*`|\\[\\[[^\\]]*\\]\\]|\\]\\([^)]*\\)|https?://\\S+)" +
    "|(?<![\\p{L}\\p{N}_])(" + safe + ")(?![\\p{L}\\p{N}_])", "giu")
  mentionCache = { title, re }
  return re
}

export function hasMention(body: string, title: string): boolean {
  return title.trim().length >= 3 &&
    [...body.matchAll(mention(title.trim()))].some(m => m[2])
}

export function linkMention(body: string, title: string): string {
  let done = false
  return body.replace(mention(title.trim()), (all, skip, word) => {
    if (skip || done) return all
    done = true
    return word === title ? `[[${title}]]` : `[[${title}|${word}]]`
  })
}
