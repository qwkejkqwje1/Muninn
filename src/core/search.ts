// Единый поисковый движок Muninn (0.8): Ctrl+K, фильтр списка и
// matchesFilter ходят сюда. «ё» равно «е», OCR-текст картинок ищется
// везде, операторы: #тег, в:папка, has:link/image/task, is:inbox,
// color:<цвет>. Опечатки прощаются в разумных пределах: слово от
// 4 букв — одна правка, от 7 — две; точное вхождение всегда в приоритете.

export const foldText = (text: string) =>
  text.normalize("NFC").toLowerCase().replace(/ё/g, "е")

export interface SearchQuery {
  words: string[]
  tags: string[]
  folders: string[]
  hasLink: boolean
  hasImage: boolean
  hasTask: boolean
  isInbox: boolean
  color?: string
}

const COLORS = new Set(["default", "amber", "green", "blue", "violet", "rose"])

export function parseSearch(text: string): SearchQuery {
  const query: SearchQuery = {
    words: [], tags: [], folders: [],
    hasLink: false, hasImage: false, hasTask: false, isInbox: false
  }
  for (const token of foldText(text).split(/\s+/).filter(Boolean)) {
    if (token.startsWith("#") && token.length > 1) {
      query.tags.push(token.slice(1))
    } else if (token.startsWith("в:") && token.length > 2) {
      query.folders.push(token.slice(2))
    } else if (token === "has:link" || token === "has:url") {
      query.hasLink = true
    } else if (token === "has:image" || token === "has:photo") {
      query.hasImage = true
    } else if (token === "has:task") {
      query.hasTask = true
    } else if (token === "is:inbox" || token === "is:untagged") {
      query.isInbox = true
    } else if (token.startsWith("color:") && COLORS.has(token.slice(6))) {
      query.color = token.slice(6)
    } else {
      query.words.push(token)
    }
  }
  return query
}

export interface Searchable {
  title: string
  body: string
  folder: string
  tags: string[]
  color?: string
  images?: readonly { ocr?: string }[]
}

// Правка создаёт новый объект заметки, поэтому кэш по объекту не устаревает.
interface Index { text: string; tokens: string[] }
const indexes = new WeakMap<object, Index>()

function indexOf(note: Searchable): Index {
  let index = indexes.get(note)
  if (!index) {
    const text = foldText([
      note.title, note.folder,
      ...note.tags.map(t => "#" + t),
      note.body,
      ...(note.images ?? []).map(i => (i.ocr ?? "").replace(/\s+/g, " "))
    ].join(" "))
    index = { text, tokens: text.split(/[^\p{L}\p{N}_-]+/u).filter(Boolean) }
    indexes.set(note, index)
  }
  return index
}

// Прогрев порциями, чтобы первый поиск не ждал и интерфейс не замирал.
export function warmSearchIndex(notes: readonly Searchable[]): () => void {
  let at = 0
  let timer = setTimeout(function step() {
    for (const end = at + 250; at < Math.min(end, notes.length); at++) {
      indexOf(notes[at])
    }
    if (at < notes.length) timer = setTimeout(step, 30)
  }, 1000)
  return () => clearTimeout(timer)
}

// Расстояние Левенштейна с ранним выходом за пределом.
function withinEdits(a: string, b: string, limit: number): boolean {
  if (Math.abs(a.length - b.length) > limit) return false
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        prev[j] + 1,
        row[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
      if (row[j] < best) best = row[j]
    }
    if (best > limit) return false
    prev = row
  }
  return prev[b.length] <= limit
}

function wordMatches(word: string, index: Index): boolean {
  if (index.text.includes(word)) return true
  const limit = word.length >= 7 ? 2 : word.length >= 4 ? 1 : 0
  if (!limit) return false
  return index.tokens.some(
    token => token.length >= 4 && withinEdits(word, token, limit))
}

export function matchesSearch(note: Searchable, query: SearchQuery): boolean {
  const tags = note.tags.map(foldText)
  const folder = foldText(note.folder || "Входящие")
  if (!query.tags.every(q => tags.some(t => t.startsWith(q)))) return false
  if (!query.folders.every(q => folder.includes(q))) return false
  if (query.hasLink && !/https?:\/\/\S+/i.test(note.body)) return false
  if (query.hasImage && !(note.images?.length)) return false
  if (query.hasTask && !/^\s*[-*+] \[[ xX]\]/m.test(note.body)) return false
  if (query.isInbox &&
    !((!note.folder.trim() || folder === "входящие") && note.tags.length === 0)) {
    return false
  }
  if (query.color && note.color !== query.color) return false
  if (!query.words.length) return true
  const index = indexOf(note)
  return query.words.every(word => wordMatches(word, index))
}

export interface SnippetPart { text: string; hit: boolean }

// Сниппет с подсветкой: части, где hit — совпавшее слово запроса.
export function snippetParts(
  note: Searchable, query: SearchQuery, limit = 90
): SnippetPart[] {
  const title = foldText(note.title)
  const word = query.words.find(w => !title.includes(w))
  if (!word) return []
  const lines = [
    ...note.body.split("\n"),
    ...(note.images ?? []).map(i => i.ocr ?? "")
  ]
  for (const raw of lines) {
    const line = raw
      .replace(/<!--.*?-->/g, "")
      .replace(/^\s*(?:#{1,6}|>|[-*+](?: \[[ xX]\])?)\s+/, "")
      .trim()
    if (!line) continue
    const folded = foldText(line)
    let at = folded.indexOf(word)
    let hitLength = word.length
    if (at < 0 && word.length >= 4) {
      const limitEdits = word.length >= 7 ? 2 : 1
      for (const m of folded.matchAll(/[\p{L}\p{N}_-]+/gu)) {
        if (withinEdits(word, m[0], limitEdits)) {
          at = m.index
          hitLength = m[0].length
          break
        }
      }
    }
    if (at < 0) continue
    const start = Math.max(0, at - 30)
    const end = Math.min(line.length, start + limit)
    const parts: SnippetPart[] = []
    if (start) parts.push({ text: "…", hit: false })
    if (at > start) parts.push({ text: line.slice(start, at), hit: false })
    parts.push({ text: line.slice(at, Math.min(end, at + hitLength)), hit: true })
    if (end > at + hitLength) {
      parts.push({ text: line.slice(at + hitLength, end), hit: false })
    }
    if (end < line.length) parts.push({ text: "…", hit: false })
    return parts
  }
  return []
}

// Строка текста, в которой нашлось слово: видно, почему заметка в выдаче.
export function matchSnippet(
  note: Searchable, query: SearchQuery, limit = 90
): string {
  return snippetParts(note, query, limit).map(p => p.text).join("")
}
