import type { Note } from "./models"
import { stripTaskMarkers } from "./tasks"

// Трёхстороннее слияние заметок (0.3.0, Huginn). Сначала сравнение
// по хэшу payload, при расхождении с двух сторон — по полям: base — хэши на момент последней синхронизации
// (session.v2.noteObjects), local — хэши текущих локальных
// payload, remote — хэши из удалённого манифеста.

export interface NoteConflict {
  noteId: string
  local: Note
  remote: Note
  // Подпись пары версий: выбор владельца переживает повторный 409,
  // пока обе версии не изменились.
  signature: string
}

export interface MergeResult {
  merged: Note[]
  conflicts: NoteConflict[]
}

export type ConflictChoice = "local" | "remote" | "both"
export type ConflictChoices = Record<string, ConflictChoice>

// Смысловое равенство версий (0.6.44, расширено в 0.6.45):
// хэш payload включает updated и служебные поля, поэтому одно
// и то же содержимое, сохранённое на двух устройствах,
// давало ложный конфликт с идентичными версиями на экране.
// 0.6.44 не хватило: висящие конфликты живут в офлайн-очереди
// (локальный vault + база), при старте слияние пересчитывается,
// но невидимые владельцу различия всё ещё считались правкой:
// CRLF против LF, хвостовые пробелы/перевод строки, папка
// «Входящие» против пустой, регистр/пробелы тегов, OCR-текст
// только на одном устройстве, created. Всё это — не конфликт.
const normBody = (body: string) =>
  stripTaskMarkers(body)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "")

const normFolder = (folder: string) => {
  // Регистр, пробелы вокруг сегментов и двойные слэши — не правка
  // владельца: массовое сохранение 23.12 дало folder=200 различий
  // при одинаковом на вид пути. Отображаемое имя при этом берётся
  // у более свежей версии, сравнение — только смысловое.
  const clean = folder
    .split("/")
    .map(part => part.trim().toLowerCase())
    .filter(Boolean)
    .join("/")
  return clean === "входящие" ? "" : clean
}

const normTags = (tags: string[]) =>
  [...new Set(tags.map(t => t.trim().toLowerCase()).filter(Boolean))].sort()

type Attachment = {
  id: string
  hash?: string
  objectId?: string
  data?: string
}

// Содержимое вложения с тем же id. Хэш считается от содержимого и
// надёжнее objectId: после перезаливки объект другой, а файл тот же.
// Отсутствие хэша — ленивая загрузка, а не правка.
function sameAttachment(a: Attachment, b: Attachment): boolean {
  if (a.data && b.data) return a.data === b.data
  if (a.hash && b.hash) return a.hash === b.hash
  if (a.objectId && b.objectId) return a.objectId === b.objectId
  return true
}

function sameAttachments(
  a: readonly Attachment[] = [],
  b: readonly Attachment[] = []
): boolean {
  return a.length === b.length && a.every(item => {
    const other = b.find(entry => entry.id === item.id)
    return Boolean(other && sameAttachment(item, other))
  })
}

// Правка владельца — это изменение одного из этих полей. OCR сюда
// не входит намеренно: это производные данные, движок на разных
// устройствах читает одну картинку по-разному. Служебные updated,
// created, ссылки на объекты и миниатюры — тоже не правка.
const FIELDS = {
  title: (a: Note, b: Note) => a.title.trim() === b.title.trim(),
  body: (a: Note, b: Note) =>
    a.body === b.body || normBody(a.body) === normBody(b.body),
  folder: (a: Note, b: Note) =>
    normFolder(a.folder) === normFolder(b.folder),
  tags: (a: Note, b: Note) =>
    normTags(a.tags).join("\n") === normTags(b.tags).join("\n"),
  images: (a: Note, b: Note) => sameAttachments(a.images, b.images),
  files: (a: Note, b: Note) => sameAttachments(a.files, b.files),
  color: (a: Note, b: Note) => a.color === b.color,
  pinned: (a: Note, b: Note) => a.pinned === b.pinned,
  archived: (a: Note, b: Note) => a.archived === b.archived,
  deleted: (a: Note, b: Note) => a.deleted === b.deleted,
  pattern: (a: Note, b: Note) => a.pattern === b.pattern,
  remindAt: (a: Note, b: Note) => a.remindAt === b.remindAt
} satisfies Partial<Record<keyof Note, (a: Note, b: Note) => boolean>>

type Field = keyof typeof FIELDS
const FIELD_NAMES = Object.keys(FIELDS) as Field[]

// Поля, которыми версии реально различаются (только имена,
// без содержимого) — для диагностического журнала.
export function noteDiffFields(a: Note, b: Note): Field[] {
  return FIELD_NAMES.filter(field => !FIELDS[field](a, b))
}

// OCR и ссылки на объекты есть не у каждой стороны: недостающее
// берём из второй, если это та же картинка или тот же файл.
function fillAttachments<T extends Attachment>(
  items: T[], from: readonly T[] = []
): T[] {
  return items.map(item => {
    const other = from.find(entry => entry.id === item.id)
    if (!other || !sameAttachment(item, other)) return item
    const merged = { ...item } as Record<string, unknown>
    for (const [key, value] of Object.entries(other)) {
      // Пустой OCR («текста нет») уступает найденному тексту.
      if (merged[key] === undefined || (key === "ocr" && !merged[key])) {
        merged[key] = value ?? merged[key]
      }
    }
    return merged as T
  })
}

// Слияние двух версий по полям относительно общего предка. Поле,
// изменённое одной стороной, берётся у неё; одинаково изменённое
// обеими — у более свежей. null — одно поле изменено по-разному,
// либо одна сторона удалила заметку, а другая правила содержимое.
export function mergeFields(
  base: Note | undefined, local: Note, remote: Note
): Note | null {
  const newer = local.updated >= remote.updated ? local : remote
  const older = newer === local ? remote : local
  const merged: Note = { ...newer }

  for (const field of FIELD_NAMES) {
    const same = FIELDS[field]
    let source: Note
    if (same(local, remote)) source = newer
    else if (base && same(local, base)) source = remote
    else if (base && same(remote, base)) source = local
    else return null
    Object.assign(merged, { [field]: source[field] })
  }

  if (base && !base.deleted && local.deleted !== remote.deleted) {
    const kept = local.deleted ? remote : local
    const edited = (["title", "body", "images", "files"] as const)
      .some(field => !FIELDS[field](kept, base))
    if (edited) return null
  }

  merged.images = fillAttachments(
    fillAttachments(merged.images, newer.images), older.images)
  if (merged.files) {
    merged.files = fillAttachments(
      fillAttachments(merged.files, newer.files), older.files)
  }
  merged.created = Math.min(local.created, remote.created)
  return merged
}

export function mergeNotes(
  base: Record<string, { hash: string }>,
  local: Note[],
  localHashes: Record<string, string>,
  remote: Note[],
  remoteHashes: Record<string, string>,
  // Содержимое общего предка для заметок, изменённых с двух сторон.
  // Без него (объект вычищен) сливаются только совпавшие версии.
  baseNotes: ReadonlyMap<string, Note> = new Map()
): MergeResult {
  const left = new Map(local.map(note => [note.id, note]))
  const right = new Map(remote.map(note => [note.id, note]))
  const merged: Note[] = []
  const conflicts: NoteConflict[] = []

  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const localNote = left.get(id)
    const remoteNote = right.get(id)

    // Отсутствие записи не равно удалению: удаление в Muninn —
    // payload с deleted=true, поэтому новая заметка любой стороны
    // просто берётся.
    if (!localNote || !remoteNote) {
      merged.push((localNote ?? remoteNote)!)
      continue
    }

    const before = base[id]?.hash
    const localHash = localHashes[id]
    const remoteHash = remoteHashes[id]

    if (!localHash || !remoteHash) {
      throw new Error("Не хватает хэша заметки для слияния.")
    }

    if (localHash === remoteHash || remoteHash === before) {
      merged.push(localNote)
    } else if (localHash === before) {
      merged.push(remoteNote)
    } else {
      const combined = mergeFields(
        baseNotes.get(id), localNote, remoteNote)
      if (combined) {
        merged.push(combined)
      } else {
        conflicts.push({
          noteId: id,
          local: localNote,
          remote: remoteNote,
          signature: id + ":" + localHash + ":" + remoteHash
        })
      }
    }
  }

  return { merged, conflicts }
}

export function resolveConflicts(
  result: MergeResult,
  choices: ConflictChoices,
  date: string,
  uuid: () => string = () => crypto.randomUUID()
): Note[] {
  const notes = result.merged.slice()

  for (const conflict of result.conflicts) {
    // По умолчанию обе версии: потеря данных — только явный выбор.
    const choice = choices[conflict.signature] ?? "both"

    if (choice !== "remote") {
      notes.push(conflict.local)
    }

    if (choice === "remote") {
      notes.push(conflict.remote)
    }

    if (choice === "both") {
      const suffix = " (конфликт, " + date + ")"
      let body = conflict.remote.body
      const images = conflict.remote.images.map(image => {
        const id = uuid()
        body = body.replace(
          new RegExp("muninn-img:" + image.id, "gi"), "muninn-img:" + id)
        return { ...image, id }
      })
      notes.push({
        ...conflict.remote,
        id: uuid(),
        title: (conflict.remote.title || "Без названия")
          .slice(0, 300 - suffix.length) + suffix,
        body,
        // Новые id картинок: ссылки objectId сохраняются, карты
        // вложений persistV2 пересоберёт по новым id.
        images
      })
    }
  }

  return notes
}
