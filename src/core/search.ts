// Разбор запроса Ctrl+K: слова, «#тег», «в:папка». «ё» равно «е».

export const foldText = (text: string) =>
  text.toLowerCase().replace(/ё/g, "е")

export interface SearchQuery {
  words: string[]
  tags: string[]
  folders: string[]
}

export function parseSearch(text: string): SearchQuery {
  const query: SearchQuery = { words: [], tags: [], folders: [] }
  for (const token of foldText(text).split(/\s+/).filter(Boolean)) {
    if (token.startsWith("#")) {
      if (token.length > 1) query.tags.push(token.slice(1))
    } else if (token.startsWith("в:")) {
      if (token.length > 2) query.folders.push(token.slice(2))
    } else query.words.push(token)
  }
  return query
}

interface Searchable {
  title: string
  body: string
  folder: string
  tags: string[]
}

export function matchesSearch(note: Searchable, query: SearchQuery): boolean {
  const tags = note.tags.map(foldText)
  const folder = foldText(note.folder || "Входящие")
  if (!query.tags.every(q => tags.some(t => t.startsWith(q)))) return false
  if (!query.folders.every(q => folder.includes(q))) return false
  if (!query.words.length) return true
  const text = foldText(
    [note.title, note.folder, ...note.tags, note.body].join(" "))
  return query.words.every(word => text.includes(word))
}

// Строка текста, в которой нашлось слово: видно, почему заметка в выдаче.
export function matchSnippet(
  note: Searchable, query: SearchQuery, limit = 90
): string {
  const title = foldText(note.title)
  const word = query.words.find(w => !title.includes(w))
  if (!word) return ""
  for (const raw of note.body.split("\n")) {
    const line = raw
      .replace(/<!--.*?-->/g, "")
      .replace(/^\s*(?:#{1,6}|>|[-*+](?: \[[ xX]\])?)\s+/, "")
      .trim()
    const at = foldText(line).indexOf(word)
    if (at < 0) continue
    const start = Math.max(0, at - 30)
    return (start ? "…" : "") + line.slice(start, start + limit) +
      (line.length > start + limit ? "…" : "")
  }
  return ""
}
