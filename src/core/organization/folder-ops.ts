import { normalizeFolder, safeFolder } from "./folders"

// Папки как полноценные объекты.
//
// Путь заметки остаётся «источником правды» (так же устроены
// Obsidian и файловые системы, экспорт и импорт не ломаются),
// а реестр папок хранит то, что путь выразить не может: пустые
// папки, цвет и порядок. Переименование, перенос и удаление —
// атомарные операции над хранилищем: одна правка, одна синхронизация.

export const INBOX_FOLDER = "Входящие"

export type FolderColor =
  "default" | "violet" | "blue" | "green" | "amber" | "rose"

export interface FolderMeta {
  path: string
  color?: FolderColor
  order?: number
}

interface NoteLike {
  folder: string
  deleted: boolean
  updated: number
}

export interface FolderVault<N extends NoteLike = NoteLike> {
  notes: N[]
  folders: FolderMeta[]
  // 1.0.12: ярлыки разделов внутри папок живут в sectionPrefs;
  // перенос и удаление папки обязаны двигать их вместе с ней.
  sectionPrefs?: {
    order?: string[]
    icons?: Record<string, string>
    sort?: "alpha" | "count" | "custom"
    empty?: string[]
    parents?: Record<string, string>
    colors?: Record<string, string>
  }
}

// Ярлыки разделов после переноса/удаления папки: значение
// (путь папки-родителя) преобразуется той же функцией, что и
// пути папок; undefined — ярлык убирается.
function remapParents<V extends FolderVault>(
  vault: V, map: (folder: string) => string | undefined
): V["sectionPrefs"] {
  const prefs = vault.sectionPrefs
  if (!prefs?.parents) return prefs
  const parents: Record<string, string> = {}
  for (const [section, folder] of Object.entries(prefs.parents)) {
    const next = map(safeFolder(folder))
    if (next) parents[section] = next
  }
  return { ...prefs, parents }
}

export interface FolderTreeNode {
  name: string
  path: string
  directCount: number
  totalCount: number
  color?: FolderColor
  order?: number
  // Папка без заметок: существует только в реестре.
  empty: boolean
  children: FolderTreeNode[]
}

function ancestors(path: string): string[] {
  const parts = path.split("/")
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"))
}

function under(path: string, root: string): boolean {
  return path === root || path.startsWith(root + "/")
}

function replacePrefix(path: string, from: string, to: string): string {
  return normalizeFolder(to + path.slice(from.length))
}

// Все существующие пути: из заметок, из реестра и их предки.
export function allFolderPaths(vault: FolderVault): string[] {
  const set = new Set<string>()
  for (const note of vault.notes) {
    if (note.deleted) continue
    const path = (safeFolder(note.folder) || INBOX_FOLDER)
    for (const a of ancestors(path)) set.add(a)
  }
  for (const meta of vault.folders) {
    const path = safeFolder(meta.path)
    if (path) for (const a of ancestors(path)) set.add(a)
  }
  return [...set].sort((a, b) => a.localeCompare(b, "ru"))
}

export function buildFullTree(vault: FolderVault): FolderTreeNode[] {
  const meta = new Map(
    vault.folders.map(m => [safeFolder(m.path), m] as const))
  const nodes = new Map<string, FolderTreeNode>()

  const roots: FolderTreeNode[] = []
  for (const path of allFolderPaths(vault)) {
    const parts = path.split("/")
    const node: FolderTreeNode = {
      name: parts[parts.length - 1],
      path,
      directCount: 0,
      totalCount: 0,
      color: meta.get(path)?.color,
      order: meta.get(path)?.order,
      empty: true,
      children: []
    }
    nodes.set(path, node)
    const parent = nodes.get(parts.slice(0, -1).join("/"))
    ;(parent ? parent.children : roots).push(node)
  }

  for (const note of vault.notes) {
    if (note.deleted) continue
    const path = (safeFolder(note.folder) || INBOX_FOLDER)
    nodes.get(path)!.directCount++
    for (const a of ancestors(path)) nodes.get(a)!.totalCount++
  }
  for (const node of nodes.values()) node.empty = node.totalCount === 0

  const sort = (list: FolderTreeNode[]) => {
    list.sort((a, b) =>
      (a.order ?? Infinity) - (b.order ?? Infinity) ||
      a.name.localeCompare(b.name, "ru"))
    list.forEach(n => sort(n.children))
  }
  sort(roots)
  return roots
}

export function folderExists(vault: FolderVault, path: string): boolean {
  return allFolderPaths(vault).includes(normalizeFolder(path))
}

function withMeta<V extends FolderVault>(
  vault: V, folders: FolderMeta[]
): V {
  return { ...vault, folders }
}

export function createFolder<V extends FolderVault>(
  vault: V, path: string
): V {
  const clean = normalizeFolder(path)
  if (!clean) throw new Error("Укажите название папки.")
  if (clean.includes("/") === false && clean === INBOX_FOLDER) {
    return vault
  }
  if (folderExists(vault, clean)) {
    throw new Error("Такая папка уже есть.")
  }
  return withMeta(vault, [...vault.folders, { path: clean }])
}

// Переименование и перенос — одна операция: путь папки меняется
// вместе со всем содержимым. Если целевая папка существует,
// содержимое сливается в неё.
export function moveFolder<V extends FolderVault>(
  vault: V, from: string, to: string, now = Date.now()
): V {
  const oldPath = normalizeFolder(from)
  const newPath = normalizeFolder(to)
  if (!oldPath || !newPath) throw new Error("Укажите название папки.")
  if (oldPath === newPath) return vault
  if (under(newPath, oldPath)) {
    throw new Error("Нельзя переместить папку внутрь себя.")
  }

  const notes = vault.notes.map(note => {
    const current = (safeFolder(note.folder) || INBOX_FOLDER)
    if (!under(current, oldPath)) return note
    const folder = replacePrefix(current, oldPath, newPath)
    if (folder.length > 100) {
      throw new Error("Путь папки длиннее 100 символов. Сократите название.")
    }
    return { ...note, folder, updated: now }
  })

  // Мета перенесённых папок; при слиянии побеждает мета цели:
  // сначала записи, которые не переезжают, потом переезжающие
  // там, где место ещё свободно.
  const registry = new Map<string, FolderMeta>()
  for (const meta of vault.folders) {
    const path = safeFolder(meta.path)
    if (!under(path, oldPath)) registry.set(path, meta)
  }
  for (const meta of vault.folders) {
    const path = safeFolder(meta.path)
    if (!under(path, oldPath)) continue
    const target = replacePrefix(path, oldPath, newPath)
    if (!registry.has(target)) registry.set(target, { ...meta, path: target })
  }
  // Сама папка должна остаться видимой, даже если была пустой.
  if (!registry.has(newPath)) registry.set(newPath, { path: newPath })

  return {
    ...vault, notes, folders: [...registry.values()],
    sectionPrefs: remapParents(vault, folder =>
      under(folder, oldPath) ? replacePrefix(folder, oldPath, newPath) : folder)
  }
}

export function moveFolderInto<V extends FolderVault>(
  vault: V, path: string, newParent: string
): V {
  const name = normalizeFolder(path).split("/").pop()!
  const parent = normalizeFolder(newParent)
  return moveFolder(vault, path, parent ? parent + "/" + name : name)
}

export type DeleteMode = "keep-contents" | "trash-contents"

// «keep-contents»: папка исчезает, заметки и подпапки поднимаются
// на уровень выше (корень — «Входящие»). «trash-contents»: заметки
// папки уходят в корзину; корзину можно очистить только вручную.
export function deleteFolder<V extends FolderVault>(
  vault: V, path: string, mode: DeleteMode, now = Date.now()
): V {
  const target = normalizeFolder(path)
  if (!target) throw new Error("Укажите папку.")

  if (mode === "trash-contents") {
    return {
      ...vault,
      notes: vault.notes.map(note =>
        under(normalizeFolder(note.folder || INBOX_FOLDER), target)
          ? { ...note, deleted: true, updated: now }
          : note),
      folders: vault.folders.filter(m => !under(safeFolder(m.path), target)),
      // Папки больше нет: ярлыки внутри неё убираются, раздел жив.
      sectionPrefs: remapParents(vault, folder =>
        under(folder, target) ? undefined : folder)
    }
  }

  const parent = target.split("/").slice(0, -1).join("/")
  const notes = vault.notes.map(note => {
    const current = (safeFolder(note.folder) || INBOX_FOLDER)
    if (!under(current, target)) return note
    const rest = current.slice(target.length)       // "" или "/под/папка"
    const next = parent
      ? normalizeFolder(parent + rest)
      : normalizeFolder(rest.replace(/^\//, "")) || INBOX_FOLDER
    return { ...note, folder: next, updated: now }
  })

  const folders: FolderMeta[] = []
  for (const meta of vault.folders) {
    const p = safeFolder(meta.path)
    if (p === target) continue
    if (under(p, target)) {
      const rest = p.slice(target.length).replace(/^\//, "")
      folders.push({ ...meta, path: parent ? parent + "/" + rest : rest })
    } else folders.push(meta)
  }
  return {
    ...vault, notes, folders,
    // Ярлыки поднимаются на уровень выше вместе с подпапками;
    // ярлык в самой удалённой папке уходит к её родителю.
    sectionPrefs: remapParents(vault, folder => {
      if (!under(folder, target)) return folder
      const rest = folder.slice(target.length).replace(/^\//, "")
      const next = parent ? (rest ? parent + "/" + rest : parent) : rest
      return next || undefined
    })
  }
}

export function setFolderColor<V extends FolderVault>(
  vault: V, path: string, color: FolderColor | undefined
): V {
  const clean = normalizeFolder(path)
  const rest = vault.folders.filter(m => safeFolder(m.path) !== clean)
  const existing = vault.folders.find(m => safeFolder(m.path) === clean)
  const meta: FolderMeta = { ...existing, path: clean, color }
  if (!color) delete meta.color
  return withMeta(vault, [...rest, meta])
}

export function setFolderOrder<V extends FolderVault>(
  vault: V, orderedPaths: string[]
): V {
  const index = new Map(orderedPaths.map((p, i) => [normalizeFolder(p), i]))
  const folders = new Map(
    vault.folders.map(m => [safeFolder(m.path), m] as const))
  for (const path of orderedPaths.map(normalizeFolder)) {
    folders.set(path, { ...folders.get(path), path, order: index.get(path) })
  }
  return withMeta(vault, [...folders.values()])
}

// Слияние реестров при конфликте синхронизации. 1.0.15:
// трёхстороннее по общему предку — удалённая на одной стороне
// пустая папка не воскресает от другой, чужая смена цвета/порядка
// не затирается локальной stale-копией. Без предка — объединение,
// локальная сторона главнее (прежнее поведение).
export function mergeFolderMeta(
  base: FolderMeta[] | undefined,
  local: FolderMeta[],
  remote: FolderMeta[]
): FolderMeta[] {
  const byPath = (list?: FolderMeta[]) => new Map(
    (list ?? []).map(m => [normalizeFolder(m.path), m] as const))
  const baseMap = byPath(base)
  const localMap = byPath(local)
  const remoteMap = byPath(remote)
  const equal = (a?: FolderMeta, b?: FolderMeta) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const out: FolderMeta[] = []
  for (const key of new Set([
    ...localMap.keys(), ...remoteMap.keys()
  ])) {
    const b = baseMap.get(key)
    const l = localMap.get(key)
    const r = remoteMap.get(key)
    const chosen = base === undefined
      ? (l ?? r)
      : equal(l, b) ? r : l
    if (chosen) out.push(chosen)
  }
  return out
}

// Пути для выпадающих списков с отступами.
export function folderOptions(vault: FolderVault): {
  path: string
  label: string
}[] {
  return allFolderPaths(vault).map(path => {
    const parts = path.split("/")
    return {
      path,
      label: "\u00A0\u00A0".repeat(parts.length - 1) + parts[parts.length - 1]
    }
  })
}
