import {
  INBOX_FOLDER, allFolderPaths, type FolderMeta
} from "./folder-ops"
import { normalizeFolder, safeFolder } from "./folders"

// 1.0.12: папки и разделы живут вместе.
// - Папку можно превратить в раздел: заметки получают метку,
//   папка исчезает. Только по команде владельца, по одной.
// - Раздел можно добавить ярлыком внутрь папки для навигации:
//   заметки и метки при этом не трогаются.
// Реестр пустых разделов и ярлыков — в sectionPrefs манифеста.

export interface SectionPrefsData {
  order?: string[]
  icons?: Record<string, string>
  sort?: "alpha" | "count" | "custom"
  // Пустые разделы: существуют без единой метки.
  empty?: string[]
  // Ярлык раздела внутри папки: ключ — раздел (нижний регистр),
  // значение — путь папки-родителя.
  parents?: Record<string, string>
  // Цвет раздела, перенесённый из папки при превращении.
  colors?: Record<string, string>
}

interface SectionNote {
  id?: string
  folder: string
  tags: string[]
  deleted: boolean
  updated: number
}

export interface SectionVault<N extends SectionNote = SectionNote> {
  notes: N[]
  folders: FolderMeta[]
  sectionPrefs?: SectionPrefsData
}

const keyOf = (path: string) => path.toLowerCase()
const under = (path: string, root: string) =>
  path === root || path.startsWith(root + "/")
const underKey = (path: string, root: string) =>
  under(keyOf(path), keyOf(root))

export function normalizeSection(raw: string): string {
  return normalizeFolder(raw.replace(/^#+/, ""))
}

// Папки, завязанные на служебную логику: превращать нельзя.
const PROTECTED = ["входящие", "шаблоны", "дневник", "импорт"]

export function protectedFolderReason(path: string): string | null {
  const clean = safeFolder(path)
  const root = keyOf(clean.split("/")[0] ?? "")
  if (!PROTECTED.includes(root)) return null
  if (root === "входящие")
    return "«Входящие» — папка по умолчанию, превратить её в раздел нельзя."
  return `Папка «${clean.split("/")[0]}» служебная: на неё завязаны ` +
    "шаблоны, заметка дня или очистка импорта, превратить её в раздел нельзя."
}

// Куда превратится папка: с тем же путём или внутрь раздела.
export function conversionTarget(path: string, intoSection?: string): string {
  const clean = normalizeFolder(path)
  if (!intoSection) return clean
  const into = normalizeSection(intoSection)
  return into + "/" + clean.split("/").pop()!
}

export function sectionExists(
  vault: SectionVault, path: string
): boolean {
  const clean = safeFolder(path)
  if (!clean) return false
  if ((vault.sectionPrefs?.empty ?? []).some(p => underKey(p, clean)))
    return true
  if (vault.sectionPrefs?.parents?.[keyOf(clean)]) return true
  return vault.notes.some(n =>
    n.tags.some(tag => underKey(safeFolder(tag), clean)))
}

function folderExistsLoose(vault: SectionVault, path: string): boolean {
  const clean = safeFolder(path)
  return vault.notes.some(n => underKey(safeFolder(n.folder) || INBOX_FOLDER, clean)) ||
    vault.folders.some(m => underKey(safeFolder(m.path), clean))
}

export interface ConvertPreview {
  path: string
  target: string
  direct: number
  nested: number
  trashed: number
  total: number
  merges: boolean
  empty: boolean
}

export function previewConvertFolder(
  vault: SectionVault, path: string, intoSection?: string
): ConvertPreview {
  const clean = normalizeFolder(path)
  const reason = protectedFolderReason(clean)
  if (reason) throw new Error(reason)
  if (!folderExistsLoose(vault, clean))
    throw new Error("Такой папки нет.")
  const target = conversionTarget(clean, intoSection)
  if (intoSection && underKey(target, clean) && keyOf(target) !== keyOf(clean))
    throw new Error("Нельзя превратить папку внутрь неё самой.")
  let direct = 0, nested = 0, trashed = 0
  for (const note of vault.notes) {
    const folder = safeFolder(note.folder) || INBOX_FOLDER
    if (!underKey(folder, clean)) continue
    if (note.deleted) trashed++
    else if (keyOf(folder) === keyOf(clean)) direct++
    else nested++
    const tag = target + folder.slice(clean.length)
    if (tag.length > 100)
      throw new Error(
        "Метка получится длиннее 100 символов. Сократите названия.")
    if (note.tags.length >= 100 &&
        !note.tags.some(t => keyOf(t) === keyOf(tag)))
      throw new Error(
        "У одной из заметок уже 100 меток, новую добавить нельзя.")
  }
  return {
    path: clean,
    target,
    direct,
    nested,
    trashed,
    total: direct + nested + trashed,
    merges: sectionExists(vault, target),
    empty: direct + nested + trashed === 0
  }
}

// Превращение папки (со всем поддеревом) в раздел одной правкой.
export function convertFolderToSection<V extends SectionVault>(
  vault: V, path: string, intoSection?: string, now = Date.now()
): V {
  const preview = previewConvertFolder(vault, path, intoSection)
  const { path: clean, target } = preview

  const notes = vault.notes.map(note => {
    const folder = safeFolder(note.folder) || INBOX_FOLDER
    if (!underKey(folder, clean)) return note
    const tag = target + folder.slice(clean.length)
    const tags = note.tags.some(t => keyOf(t) === keyOf(tag))
      ? note.tags
      : [...note.tags, tag]
    return { ...note, folder: INBOX_FOLDER, tags, updated: now }
  })

  const folders = vault.folders.filter(
    m => !underKey(safeFolder(m.path), clean))

  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  // Пустой раздел и пустые подпапки не должны пропасть.
  const empty = [...(prefs.empty ?? [])]
  const addEmpty = (p: string) => {
    if (!empty.some(x => keyOf(x) === keyOf(p))) empty.push(p)
  }
  addEmpty(target)
  const colors = { ...(prefs.colors ?? {}) }
  for (const meta of vault.folders) {
    const p = safeFolder(meta.path)
    if (!underKey(p, clean)) continue
    const mapped = target + p.slice(clean.length)
    addEmpty(mapped)
    if (meta.color && meta.color !== "default" &&
        !colors[keyOf(mapped)])
      colors[keyOf(mapped)] = meta.color
  }
  prefs.empty = empty
  if (Object.keys(colors).length) prefs.colors = colors
  // Место в порядке: только если свой порядок уже задан, иначе
  // создание order молча включило бы пользовательскую сортировку.
  if (prefs.order && !prefs.order.includes(keyOf(target)))
    prefs.order = [...prefs.order, keyOf(target)]
  // Ярлыки разделов, жившие внутри превращённой папки, поднимаются
  // к её родителю, а не пропадают вместе с папкой.
  if (prefs.parents) {
    const parent = clean.split("/").slice(0, -1).join("/")
    const parents: Record<string, string> = {}
    for (const [section, folder] of Object.entries(prefs.parents)) {
      if (!underKey(folder, clean)) parents[section] = folder
      else if (parent) parents[section] = parent
    }
    prefs.parents = parents
  }

  return { ...vault, notes, folders, sectionPrefs: prefs }
}

export interface ConversionSnapshot {
  notes: { id: string; folder: string; tags: string[]; updated: number }[]
  folders: FolderMeta[]
  sectionPrefs?: SectionPrefsData
}

export function snapshotConversion(
  vault: SectionVault, path: string
): ConversionSnapshot {
  const clean = safeFolder(path)
  return {
    notes: vault.notes
      .filter(n => n.id && underKey(safeFolder(n.folder) || INBOX_FOLDER, clean))
      .map(n => ({
        id: n.id!, folder: n.folder, tags: [...n.tags], updated: n.updated
      })),
    folders: structuredClone(vault.folders),
    sectionPrefs: vault.sectionPrefs
      ? structuredClone(vault.sectionPrefs)
      : undefined
  }
}

// Отмена превращения одной правкой: поля затронутых заметок,
// реестр папок и настройки разделов — как было до превращения.
export function restoreConversion<V extends SectionVault>(
  vault: V, snapshot: ConversionSnapshot
): V {
  const byId = new Map(snapshot.notes.map(n => [n.id, n]))
  return {
    ...vault,
    notes: vault.notes.map(note => {
      const was = note.id ? byId.get(note.id) : undefined
      return was
        ? { ...note, folder: was.folder, tags: [...was.tags], updated: was.updated }
        : note
    }),
    folders: structuredClone(snapshot.folders),
    sectionPrefs: snapshot.sectionPrefs
      ? structuredClone(snapshot.sectionPrefs)
      : undefined
  }
}

// Создание пустого раздела руками.
export function createSection<V extends SectionVault>(
  vault: V, rawPath: string
): V {
  const clean = normalizeSection(rawPath)
  if (!clean) throw new Error("Укажите название раздела.")
  if (keyOf(clean) === keyOf(INBOX_FOLDER))
    throw new Error("«Входящие» уже есть.")
  if (allFolderPaths(vault).some(p => keyOf(p) === keyOf(clean)))
    throw new Error(
      "Такая папка уже есть. Превратите её в раздел из меню папки.")
  if (sectionExists(vault, clean))
    throw new Error("Такой раздел уже есть.")
  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  prefs.empty = [...(prefs.empty ?? []), clean]
  return { ...vault, sectionPrefs: prefs }
}

// Ярлык раздела внутри папки: только навигация, заметки не трогаем.
export function addSectionToFolder<V extends SectionVault>(
  vault: V, section: string, folder: string
): V {
  const cleanSection = normalizeSection(section)
  const cleanFolder = normalizeFolder(folder)
  if (keyOf(cleanFolder) === keyOf(INBOX_FOLDER))
    throw new Error("В «Входящие» ярлык не добавить: это не обычная папка.")
  if (allFolderPaths(vault).some(p => keyOf(p) === keyOf(cleanSection)))
    throw new Error("Это папка, а не раздел: она и так в дереве папок.")
  if (!sectionExists(vault, cleanSection))
    throw new Error("Такого раздела нет.")
  const existing = allFolderPaths(vault)
    .find(p => keyOf(p) === keyOf(cleanFolder))
  if (!existing) throw new Error("Такой папки нет.")
  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  prefs.parents = { ...(prefs.parents ?? {}), [keyOf(cleanSection)]: existing }
  return { ...vault, sectionPrefs: prefs }
}

export function removeSectionFromFolder<V extends SectionVault>(
  vault: V, section: string
): V {
  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  if (!prefs.parents?.[keyOf(safeFolder(section))]) return vault
  const parents = { ...prefs.parents }
  delete parents[keyOf(safeFolder(section))]
  prefs.parents = parents
  return { ...vault, sectionPrefs: prefs }
}

// Почему пустой раздел нельзя удалить; null — можно. Счётчик в
// списке разделов считает только активные заметки, а здесь честно
// смотрим все: метка в корзине или архиве раздел непустым делает,
// иначе после восстановления заметки раздел воскрес бы сам.
export function emptySectionBlocker(
  vault: SectionVault, path: string
): string | null {
  const clean = safeFolder(path)
  if (!clean) return "Укажите раздел."
  const registered = (vault.sectionPrefs?.empty ?? [])
    .some(p => keyOf(safeFolder(p)) === keyOf(clean))
  if (!registered)
    return "Такого пустого раздела нет: удалить можно только раздел " +
      "из реестра пустых, раздел-метку удаляют снятием меток с заметок."
  const hasNotes = vault.notes.some(note =>
    note.tags.some(tag => underKey(safeFolder(tag), clean)) ||
    underKey(safeFolder(note.folder) || INBOX_FOLDER, clean))
  if (hasNotes)
    return `Раздел «${clean}» не пустой: в нём есть заметки ` +
      "(включая архив и корзину), удалить его нельзя."
  return null
}

// Удаление пустого раздела: только реестр и настройки, заметки
// никогда не трогаются. Вложенные пустые подразделы уходят вместе
// с родителем, записи ярлыков/цветов/значков/порядка чистятся.
export function deleteEmptySection<V extends SectionVault>(
  vault: V, path: string
): V {
  const clean = normalizeSection(path)
  const blocker = emptySectionBlocker(vault, clean)
  if (blocker) throw new Error(blocker)
  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  prefs.empty = (prefs.empty ?? [])
    .filter(p => !underKey(safeFolder(p), clean))
  const cleanRecord = (
    record: Record<string, string> | undefined
  ): Record<string, string> | undefined => {
    if (!record) return undefined
    const next = Object.fromEntries(
      Object.entries(record).filter(([k]) => !underKey(k, clean)))
    return Object.keys(next).length ? next : undefined
  }
  prefs.parents = cleanRecord(prefs.parents)
  prefs.colors = cleanRecord(prefs.colors)
  prefs.icons = cleanRecord(prefs.icons)
  if (prefs.order)
    prefs.order = prefs.order.filter(p => !underKey(p, clean))
  return { ...vault, sectionPrefs: prefs }
}

// 1.0.13: переименование/перенос раздела. Раздел — это метки
// заметок и реестр sectionPrefs, поэтому перенос «Одежда/игры»
// в корень «игры» — переписывание префикса меток одной правкой.
export interface RenameSectionPreview {
  from: string
  to: string
  notes: number
  merges: boolean
}

function renameTarget(
  vault: SectionVault, fromRaw: string, toRaw: string
): { from: string; to: string } {
  const from = normalizeSection(fromRaw)
  const to = normalizeSection(toRaw)
  if (!from) throw new Error("Укажите раздел.")
  if (!to) throw new Error("Укажите новое название раздела.")
  if (keyOf(from) === keyOf(to))
    throw new Error("Раздел уже так называется.")
  if (underKey(to, from))
    throw new Error("Нельзя перенести раздел внутрь него самого.")
  const reason = protectedFolderReason(from) ?? protectedFolderReason(to)
  if (reason) throw new Error(reason)
  if (!sectionExists(vault, from))
    throw new Error("Такого раздела нет.")
  if (allFolderPaths(vault).some(p => underKey(p, from)))
    throw new Error(
      "Это папка, а не раздел: папки переименовывают из меню папки.")
  if (allFolderPaths(vault).some(p => keyOf(p) === keyOf(to)))
    throw new Error(
      "Такая папка уже есть. Сначала превратите её в раздел " +
      "или выберите другое название.")
  return { from, to }
}

export function previewRenameSection(
  vault: SectionVault, fromRaw: string, toRaw: string
): RenameSectionPreview {
  const { from, to } = renameTarget(vault, fromRaw, toRaw)
  const notes = vault.notes.filter(note =>
    note.tags.some(tag => underKey(safeFolder(tag), from))).length
  return { from, to, notes, merges: sectionExists(vault, to) }
}

export function renameSection<V extends SectionVault>(
  vault: V, fromRaw: string, toRaw: string, now = Date.now()
): V {
  const { from, to } = renameTarget(vault, fromRaw, toRaw)
  const mapPath = (path: string) =>
    underKey(path, from) ? to + path.slice(from.length) : path

  const notes = vault.notes.map(note => {
    if (!note.tags.some(tag => underKey(safeFolder(tag), from)))
      return note
    const seen = new Set<string>()
    const tags: string[] = []
    for (const tag of note.tags) {
      const clean = safeFolder(tag)
      const next = clean && underKey(clean, from)
        ? to + clean.slice(from.length)
        : tag
      if (seen.has(keyOf(next))) continue
      seen.add(keyOf(next))
      tags.push(next)
    }
    return { ...note, tags, updated: now }
  })

  const prefs: SectionPrefsData = { ...vault.sectionPrefs }
  if (prefs.empty) {
    const seen = new Set<string>()
    prefs.empty = prefs.empty
      .map(p => mapPath(safeFolder(p)))
      .filter(p => {
        if (seen.has(keyOf(p))) return false
        seen.add(keyOf(p))
        return true
      })
  }
  const mapRecord = (
    record: Record<string, string> | undefined
  ): Record<string, string> | undefined => {
    if (!record) return undefined
    const next: Record<string, string> = {}
    // Существующий целевой раздел при слиянии сохраняет свои
    // значок/цвет/ярлык: сначала кладём его записи, потом
    // перенесённые — только в свободные ключи.
    for (const [k, v] of Object.entries(record))
      if (!underKey(k, from)) next[k] = v
    for (const [k, v] of Object.entries(record)) {
      if (!underKey(k, from)) continue
      const mapped = keyOf(mapPath(k))
      if (!(mapped in next)) next[mapped] = v
    }
    return Object.keys(next).length ? next : undefined
  }
  prefs.parents = mapRecord(prefs.parents)
  prefs.colors = mapRecord(prefs.colors)
  prefs.icons = mapRecord(prefs.icons)
  if (prefs.order) {
    const seen = new Set<string>()
    prefs.order = prefs.order
      .map(p => keyOf(mapPath(p)))
      .filter(p => {
        if (seen.has(p)) return false
        seen.add(p)
        return true
      })
  }
  return { ...vault, notes, sectionPrefs: prefs }
}

// Снимок для отмены переименования: затронутые заметки и реестр.
export function snapshotSectionRename(
  vault: SectionVault, fromRaw: string
): ConversionSnapshot {
  const from = safeFolder(fromRaw)
  return {
    notes: vault.notes
      .filter(n => n.id &&
        n.tags.some(tag => underKey(safeFolder(tag), from)))
      .map(n => ({
        id: n.id!, folder: n.folder, tags: [...n.tags],
        updated: n.updated
      })),
    folders: structuredClone(vault.folders),
    sectionPrefs: vault.sectionPrefs
      ? structuredClone(vault.sectionPrefs)
      : undefined
  }
}
