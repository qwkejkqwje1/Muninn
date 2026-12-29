import { noteSchema, type FileAttachment, type Note } from "../models"
import { base64 } from "../crypto"
export type Files = Map<string, Uint8Array>
export type Source = "Keep" | "Tasks" | "Telegram" | "Obsidian"
export type Mode = "messages" | "days" | "smart" | "feed"
export type Draft = Omit<Note, "id" | "created" | "updated"> & Partial<Pick<Note, "created" | "updated">>
export interface ImportCandidate {
  note: Draft
  sourceId?: string
  warnings: string[]
  // Пути картинок в архиве (обрабатываются как изображения).
  paths: string[]
  // Пути файловых вложений (note.files): экспорт Obsidian кладёт
  // их в Attachments/ и ссылается [[Attachments/…]].
  filePaths: string[]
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
  filePaths: string[] = [],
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
  r.candidates.push({
    note, origin, paths: paths.slice(0, 10),
    filePaths: filePaths.slice(0, 10), warnings, sourceId
  })
  for (let i = 10; i < paths.length; i += 10) {
    r.candidates.push({
      note: {
        ...note,
        title: (note.title || "Без названия").slice(0, 285) + " (продолжение)",
        body: "",
      },
      origin,
      paths: paths.slice(i, i + 10),
      filePaths: [],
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

// Лимит одного файлового вложения — как при ручном прикреплении
// в редакторе (10 МиБ); схема допускает 15 МБ.
export const MAX_FILE_BYTES = 10 * 1024 * 1024

const mimeByExt: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif"
}

// Байты из архива → файловое вложение заметки. Экспорт Muninn
// именует файл «<uuid>-<имя>»: префикс срезаем, имя возвращаем.
export function fileAttachment(
  path: string, bytes: Uint8Array
): FileAttachment {
  const base = path.split("/").pop() ?? "file"
  const name = base.replace(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
    ""
  ) || base
  const ext = name.split(".").pop()?.toLowerCase() ?? ""
  return {
    id: crypto.randomUUID(),
    name: name.slice(0, 255),
    type: mimeByExt[ext] ?? "application/octet-stream",
    size: bytes.length,
    data: base64(bytes)
  }
}
