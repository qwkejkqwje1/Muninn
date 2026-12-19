import { noteSchema, type Note } from "../models"
export type Files = Map<string, Uint8Array>
export type Source = "Keep" | "Tasks" | "Telegram" | "Obsidian"
export type Mode = "messages" | "days" | "smart" | "feed"
export type Draft = Omit<Note, "id" | "created" | "updated"> & Partial<Pick<Note, "created" | "updated">>
export interface ImportCandidate {
  note: Draft
  sourceId?: string
  warnings: string[]
  paths: string[]
  origin: string
  duplicate?: boolean
}
export interface ImportReport {
  candidates: ImportCandidate[]
  skipped: string[]
}
export const report = (): ImportReport => ({ candidates: [], skipped: [] })
export function draft(folder: string): Draft {
  return {
    folder,
    title: "",
    body: "",
    tags: [],
    color: "default",
    archived: false,
    pinned: false,
    deleted: false,
    images: [],
  }
}
export function obj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x)
}
export const str = (v: unknown) => (typeof v === "string" ? v : "")
export function time(v: unknown) {
  if (v === undefined || v === null || v === "") return undefined
  const n = typeof v === "number" || /^\d+$/.test(str(v)) ? Number(v) : Date.parse(str(v))
  if (!Number.isSafeInteger(n) || n < 0 || n > 8640000000000000) throw Error("неверная дата")
  return n
}
export function attempt(r: ImportReport, name: string, fn: () => void) {
  try {
    fn()
  } catch (e) {
    r.skipped.push(`${name}: ${e instanceof Error ? e.message : "ошибка чтения"}`)
  }
}
export const read = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b)
export function add(
  r: ImportReport,
  origin: string,
  note: Draft,
  paths: string[] = [],
  warnings: string[] = [],
  sourceId?: string,
) {
  const valid = noteSchema.safeParse({
    ...note,
    id: "00000000-0000-4000-8000-000000000000",
    created: note.created ?? 0,
    updated: note.updated ?? 0,
  })
  if (!valid.success) {
    r.skipped.push(...warnings.map((w) => origin + ": " + w))
    r.skipped.push(
      `${origin}: ${valid.error.issues.map((i) => i.path.join(".") + " — " + i.message).join("; ")}`,
    )
    return
  }
  // Лимит 10 изображений на заметку: переполнение уходит в
  // заметки «(продолжение)», а не теряется.
  r.candidates.push({ note, origin, paths: paths.slice(0, 10), warnings, sourceId })
  for (let i = 10; i < paths.length; i += 10) {
    r.candidates.push({
      note: {
        ...note,
        title: (note.title || "Без названия").slice(0, 285) + " (продолжение)",
        body: "",
      },
      origin,
      paths: paths.slice(i, i + 10),
      warnings: [],
    })
  }
}
const indices = new WeakMap<Files, Map<string, string>>()
export function resolve(files: Files, origin: string, ref: string, warnings: string[]) {
  let path = ref.split("#")[0].split("|")[0].replace(/\\/g, "/")
  try {
    path = decodeURIComponent(path)
  } catch {
    /* Буквальный % в имени файла */
  }
  const dir = origin.split("/").slice(0, -1)
  for (const part of path.split("/")) {
    if (part === "..") dir.pop()
    else if (part && part !== ".") dir.push(part)
  }
  for (const p of [dir.join("/"), path]) if (files.has(p)) return p
  let index = indices.get(files)
  if (!index) {
    index = new Map()
    for (const p of files.keys()) {
      const base = p.split("/").pop()!
      index.set(base, index.has(base) ? "" : p)
    }
    indices.set(files, index)
  }
  const match = index.get(path.split("/").pop()!)
  if (!match) warnings.push(`${ref}: ${match === "" ? "несколько совпадений" : "файл не найден"}`)
  return match || undefined
}
