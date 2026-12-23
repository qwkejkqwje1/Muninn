import type { FolderEntry, Note } from "./models"
import { noteTaskProgress } from "./note-display"

export interface SectionNode {
  path: string
  name: string
  depth: number
  count: number
  pinned: boolean
  isFolder: boolean
  color?: FolderEntry["color"]
}

const DEFAULT_FOLDER = "Входящие"

function normalizeSectionPath(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/")
}

export function isInboxNote(note: Pick<Note, "folder" | "tags">): boolean {
  const f = (note.folder || "").trim()
  const hasRealFolder = Boolean(f && f !== DEFAULT_FOLDER)
  return !hasRealFolder && note.tags.length === 0
}

export function noteMatchesSection(
  note: Pick<Note, "folder" | "tags">,
  sectionPath: string
): boolean {
  const target = normalizeSectionPath(sectionPath).toLowerCase()
  if (!target) return true

  const f = normalizeSectionPath(note.folder || "").toLowerCase()
  if (f === target || f.startsWith(target + "/")) return true

  for (const tag of note.tags) {
    const t = normalizeSectionPath(tag).toLowerCase()
    if (t === target || t.startsWith(target + "/")) return true
  }
  return false
}

/**
 * Единый список «Разделов» (модель Bear + Keep):
 * объединяет вложенные #теги и папки (кроме «Входящие») в одно
 * плоское дерево без дублирования, поднимая закреплённые разделы наверх.
 */
export function buildSectionList(
  notes: readonly Note[],
  folderEntries: readonly FolderEntry[] = [],
  pinnedSections: readonly string[] = []
): { sections: SectionNode[]; inboxCount: number } {
  const pinnedSet = new Set(pinnedSections.map(p => normalizeSectionPath(p).toLowerCase()))
  const folderColorMap = new Map<string, FolderEntry["color"]>()
  const folderPathSet = new Set<string>()
  const displayCase = new Map<string, string>()

  const registerPath = (raw: string, isFolder: boolean) => {
    const clean = normalizeSectionPath(raw)
    if (!clean || clean === DEFAULT_FOLDER) return
    const parts = clean.split("/")
    let acc = ""
    for (const part of parts) {
      acc = acc ? acc + "/" + part : part
      const key = acc.toLowerCase()
      if (!displayCase.has(key)) displayCase.set(key, acc)
      if (isFolder) folderPathSet.add(key)
    }
  }

  for (const entry of folderEntries) {
    const clean = normalizeSectionPath(entry.path)
    if (!clean || clean === DEFAULT_FOLDER) continue
    registerPath(clean, true)
    if (entry.color) folderColorMap.set(clean.toLowerCase(), entry.color)
  }

  let inboxCount = 0
  for (const n of notes) {
    if (isInboxNote(n)) inboxCount++
    if (n.folder && n.folder !== DEFAULT_FOLDER) {
      registerPath(n.folder, true)
    }
    for (const tag of n.tags) {
      registerPath(tag, false)
    }
  }

  // Подсчёт уникальных заметок для каждого раздела (включая подразделы)
  const counts = new Map<string, number>()
  for (const key of displayCase.keys()) counts.set(key, 0)

  for (const n of notes) {
    const matched = new Set<string>()
    const addAncestors = (raw: string) => {
      const clean = normalizeSectionPath(raw)
      if (!clean || clean === DEFAULT_FOLDER) return
      const parts = clean.split("/")
      let acc = ""
      for (const part of parts) {
        acc = acc ? acc + "/" + part : part
        matched.add(acc.toLowerCase())
      }
    }
    if (n.folder && n.folder !== DEFAULT_FOLDER) addAncestors(n.folder)
    for (const tag of n.tags) addAncestors(tag)
    for (const key of matched) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }

  // Собираем корневые узлы и рекурсивно разворачиваем детей
  const allKeys = [...displayCase.keys()]
  const childrenOf = new Map<string, string[]>()
  const roots: string[] = []

  for (const key of allKeys) {
    const slash = key.lastIndexOf("/")
    if (slash === -1) {
      roots.push(key)
    } else {
      const parent = key.slice(0, slash)
      const list = childrenOf.get(parent) ?? []
      list.push(key)
      childrenOf.set(parent, list)
    }
  }

  const sortKeys = (keys: string[]) =>
    keys.sort((a, b) => {
      const pa = Number(pinnedSet.has(a))
      const pb = Number(pinnedSet.has(b))
      if (pa !== pb) return pb - pa
      return (displayCase.get(a) ?? a).localeCompare(
        displayCase.get(b) ?? b,
        "ru",
        { sensitivity: "base", numeric: true }
      )
    })

  const out: SectionNode[] = []
  const visit = (key: string, depth: number) => {
    const path = displayCase.get(key) ?? key
    const name = path.split("/").pop() ?? path
    out.push({
      path,
      name,
      depth,
      count: counts.get(key) ?? 0,
      pinned: pinnedSet.has(key),
      isFolder: folderPathSet.has(key),
      color: folderColorMap.get(key)
    })
    const kids = childrenOf.get(key)
    if (kids) {
      for (const kid of sortKeys(kids)) visit(kid, depth + 1)
    }
  }

  for (const root of sortKeys(roots)) visit(root, 0)

  return { sections: out, inboxCount }
}

export interface ParsedQuery {
  terms: string[]
  tags: string[]
  hasLink: boolean
  hasImage: boolean
  hasTask: boolean
  isInbox: boolean
  color?: Note["color"]
}

const VALID_COLORS = new Set<Note["color"]>([
  "default",
  "amber",
  "green",
  "blue",
  "violet",
  "rose"
])

/**
 * Разбирает строку поиска на текстовые токены и умные операторы:
 * has:link, has:image, has:task, is:inbox, color:amber, #тема.
 */
export function parseSearchQuery(raw: string): ParsedQuery {
  const result: ParsedQuery = {
    terms: [],
    tags: [],
    hasLink: false,
    hasImage: false,
    hasTask: false,
    isInbox: false
  }
  const tokens = raw.trim().split(/\s+/).filter(Boolean)
  for (const tok of tokens) {
    const lower = tok.toLowerCase()
    if (lower === "has:link" || lower === "has:url") {
      result.hasLink = true
    } else if (lower === "has:image" || lower === "has:photo") {
      result.hasImage = true
    } else if (lower === "has:task") {
      result.hasTask = true
    } else if (lower === "is:inbox" || lower === "is:untagged") {
      result.isInbox = true
    } else if (lower.startsWith("color:")) {
      const c = lower.slice(6) as Note["color"]
      if (VALID_COLORS.has(c)) result.color = c
    } else if (lower.startsWith("#") && lower.length > 1) {
      result.tags.push(normalizeSectionPath(lower.slice(1)))
    } else {
      result.terms.push(lower)
    }
  }
  return result
}

// Правка создаёт новый объект заметки, поэтому кэш не устаревает.
const haystacks = new WeakMap<Note, string>()

function haystack(note: Note): string {
  let hay = haystacks.get(note)
  if (hay === undefined) {
    hay = [
    note.title,
    note.body,
    ...note.images.map(i => (i.ocr ?? "").replace(/\s+/g, " ")),
    note.folder,
    ...note.tags.map(t => "#" + t)
  ]
    .join(" ")
    .toLowerCase()
    haystacks.set(note, hay)
  }
  return hay
}

// Прогрев порциями, чтобы первый поиск не ждал и интерфейс не замирал.
export function warmSearch(notes: Note[]): () => void {
  let at = 0
  let timer = setTimeout(function step() {
    for (const end = at + 250; at < Math.min(end, notes.length); at++) {
      haystack(notes[at])
    }
    if (at < notes.length) timer = setTimeout(step, 30)
  }, 1000)
  return () => clearTimeout(timer)
}

export function noteMatchesQuery(note: Note, parsed: ParsedQuery): boolean {
  if (parsed.hasLink && !/https?:\/\/\S+/i.test(note.body)) return false
  if (parsed.hasImage && !note.images.length) return false
  if (parsed.hasTask && !noteTaskProgress(note).total) return false
  if (parsed.isInbox && !isInboxNote(note)) return false
  if (parsed.color && note.color !== parsed.color) return false

  for (const tag of parsed.tags) {
    if (!noteMatchesSection(note, tag)) return false
  }

  if (parsed.terms.length) {
    const hay = haystack(note)
    for (const term of parsed.terms) {
      if (!hay.includes(term)) return false
    }
  }

  return true
}
