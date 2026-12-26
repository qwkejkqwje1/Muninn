import type { Note } from "./models"

// Wiki-ссылки [[Заголовок]] и [[Заголовок|подпись]] — просто текст
// в Markdown, формат хранилища не меняется. Логика перенесена из
// стенда Astra 0.4.0 и адаптирована к реальному типу Note.

export interface WikiLink {
  title: string
  alias: string
  from: number
  to: number
}

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase()
}

export function isLinkable(note: Note): boolean {
  return !note.deleted && !note.archived
}

// Ссылки не пересекают строку, вложенные [[...]] и скобки внутри
// ложной ссылки не создают: такой текст остаётся обычным Markdown.
export function parseWikiLinks(body: string): WikiLink[] {
  const links: WikiLink[] = []
  let depth = 0
  let start = 0
  let nested = false

  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\n") {
      depth = 0
      continue
    }

    if (body.slice(i, i + 2) === "[[") {
      if (!depth) {
        start = i
        nested = false
      } else {
        nested = true
      }
      depth++
      i++
    } else if (depth && body.slice(i, i + 2) === "]]") {
      depth--
      if (!depth && !nested) {
        const raw = body.slice(start + 2, i)
        const parts = raw.split("|")
        const title = (parts[0] ?? "").trim()
        const alias = (parts[1] ?? "").trim()
        if (title && !/[\[\]]/.test(raw) && parts.length <= 2) {
          links.push({ title, alias, from: start, to: i + 2 })
        }
      }
      i++
    }
  }

  return links
}

export interface LinkIndex {
  // Ключ — нормализованный заголовок; дубли отсортированы по
  // updated по убыванию, разрешение берёт первую (последнюю
  // изменённую) и честно помечается в интерфейсе.
  byTitle: Map<string, Note[]>
  // id заметки → id заметок, на которые она ссылается.
  outgoing: Map<string, Set<string>>
  // id заметки → (id ссылающейся заметки → фрагмент контекста).
  backlinks: Map<string, Map<string, string>>
}

// 0.7: разбор [[ссылок]] кэшируется по объекту заметки. Индекс
// перестраивается при переименовании черновика и синхронизации,
// но тела неизменённых заметок заново не сканируются.
const parsedCache = new WeakMap<Note, { body: string; links: WikiLink[] }>()

export function parsedLinks(note: Note): WikiLink[] {
  const cached = parsedCache.get(note)
  if (cached && cached.body === note.body) return cached.links
  const links = parseWikiLinks(note.body)
  parsedCache.set(note, { body: note.body, links })
  return links
}

export function buildLinkIndex(notes: Note[]): LinkIndex {
  const byTitle = new Map<string, Note[]>()
  const outgoing = new Map<string, Set<string>>()
  const backlinks = new Map<string, Map<string, string>>()

  // Архив и корзина в индекс не входят: ссылки на них считаются
  // несуществующими, а их собственные ссылки никого не держат.
  const all = notes
    .filter(isLinkable)
    .sort((a, b) => b.updated - a.updated)

  for (const note of all) {
    const key = normalizeTitle(note.title)
    if (key) {
      const group = byTitle.get(key)
      if (group) group.push(note)
      else byTitle.set(key, [note])
    }
    outgoing.set(note.id, new Set())
    backlinks.set(note.id, new Map())
  }

  for (const note of all) {
    for (const link of parsedLinks(note)) {
      const target = byTitle.get(normalizeTitle(link.title))?.[0]
      if (!target) continue
      outgoing.get(note.id)?.add(target.id)
      const back = backlinks.get(target.id)
      if (back && !back.has(note.id)) {
        back.set(note.id, linkContext(note.body, link))
      }
    }
  }

  return { byTitle, outgoing, backlinks }
}

// Строка с ссылкой целиком (обрезанная), чтобы в панели backlinks
// было видно, в каком контексте заметка упомянута.
function linkContext(body: string, link: WikiLink): string {
  const lineStart = body.lastIndexOf("\n", link.from - 1) + 1
  const lineEndIndex = body.indexOf("\n", link.to)
  const lineEnd = lineEndIndex === -1 ? body.length : lineEndIndex
  const line = body.slice(lineStart, lineEnd).trim()
  return line.length > 160 ? line.slice(0, 160) + "…" : line
}

export function resolveTitle(
  index: LinkIndex,
  title: string
): Note | undefined {
  return index.byTitle.get(normalizeTitle(title))?.[0]
}

// Переписывает [[старый заголовок]] на [[новый]], подпись после |
// сохраняется. Сравнение без учёта регистра и пробелов по краям.
export function renameLinks(
  body: string,
  oldTitle: string,
  newTitle: string
): string {
  let result = body
  for (const link of parseWikiLinks(body).reverse()) {
    if (normalizeTitle(link.title) !== normalizeTitle(oldTitle)) {
      continue
    }
    result =
      result.slice(0, link.from) +
      `[[${newTitle}${link.alias ? "|" + link.alias : ""}]]` +
      result.slice(link.to)
  }
  return result
}

export interface RenamePlanItem {
  note: Note
  body: string
}

// Заметки, чьи ссылки надо обновить при переименовании. Сама
// переименованная заметка и архив/корзина не трогаются.
export function planRename(
  notes: Note[],
  renamedId: string,
  oldTitle: string,
  newTitle: string
): RenamePlanItem[] {
  if (!oldTitle.trim() || normalizeTitle(oldTitle) === normalizeTitle(newTitle)) {
    return []
  }

  const plan: RenamePlanItem[] = []
  for (const note of notes) {
    if (note.id === renamedId || !isLinkable(note)) continue
    const body = renameLinks(note.body, oldTitle, newTitle)
    if (body !== note.body) plan.push({ note, body })
  }
  return plan
}
