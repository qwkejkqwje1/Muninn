import type { FolderEntry, Note } from "./models"
import { matchesSearch, parseSearch, warmSearchIndex, type SearchQuery } from "./search"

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
  pinnedSections: readonly string[] = [],
  // 1.0.12: пустые разделы из реестра (sectionPrefs.empty).
  emptySections: readonly string[] = []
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

  for (const path of emptySections) registerPath(path, false)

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

// 0.8: разбор и матчинг запроса живут в едином движке core/search.ts;
// здесь остались совместимые имена для списка и прогрева индекса.
export type ParsedQuery = SearchQuery

export function parseSearchQuery(raw: string): ParsedQuery {
  return parseSearch(raw)
}

export function warmSearch(notes: Note[]): () => void {
  return warmSearchIndex(notes)
}

export function noteMatchesQuery(note: Note, parsed: ParsedQuery): boolean {
  // Теги в списке — разделы: #дом находит и дом/кухня. Движок ищет
  // префиксом тега, что покрывает вложенность; папка — подстрокой.
  return matchesSearch(note, parsed)
}

// 1.0.10: куда положить новую заметку, созданную из открытого вида.
// Раздел бывает меткой или папкой. Метку нельзя писать в folder:
// так раздел превращался в папку. Настоящая папка — та, что есть
// в реестре, или путь, которого нет ни в одной метке.
export function placeForView(
  view: string,
  notes: readonly Pick<Note, "tags">[],
  folders: readonly Pick<FolderEntry, "path">[] = [],
  // 1.0.12: пустые разделы и ярлыки разделов внутри папок ведут
  // в раздел-метку, а не в папку-родителя ярлыка.
  emptySections: readonly string[] = []
): { folder: string; tags: string[] } {
  const path = view === "__inbox__" ? "" : normalizeSectionPath(view)
  if (!path) return { folder: DEFAULT_FOLDER, tags: [] }
  const key = path.toLowerCase()
  const registered = folders.some(
    f => normalizeSectionPath(f.path).toLowerCase() === key)
  if (registered) return { folder: path, tags: [] }
  const isTag = notes.some(n => n.tags.some(tag => {
    const t = normalizeSectionPath(tag).toLowerCase()
    return t === key || t.startsWith(key + "/")
  })) || emptySections.some(p => {
    const t = normalizeSectionPath(p).toLowerCase()
    return t === key || t.startsWith(key + "/") || key.startsWith(t + "/")
  })
  return isTag
    ? { folder: DEFAULT_FOLDER, tags: [path] }
    : { folder: path, tags: [] }
}
