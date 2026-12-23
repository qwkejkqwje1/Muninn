import type { Note } from "./models"
import { stripTaskMarkers } from "./tasks"

// Трёхстороннее слияние заметок (0.3.0, Huginn). Сравнение только
// по хэшу payload: base — хэши на момент последней синхронизации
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
  const clean = folder.trim().replace(/^\/+|\/+$/g, "")
  return clean === "Входящие" ? "" : clean
}

const normTags = (tags: string[]) =>
  [...new Set(tags.map(t => t.trim().toLowerCase()).filter(Boolean))].sort()

function noteParts(note: Note) {
  return {
    body: normBody(note.body),
    title: note.title.trim(),
    folder: normFolder(note.folder),
    tags: normTags(note.tags),
    images: note.images.map(i => i.id).sort(),
    files: (note.files ?? []).map(f => f.id + ":" + f.size).sort(),
    color: note.color,
    pinned: note.pinned,
    archived: note.archived,
    deleted: note.deleted,
    pattern: note.pattern ?? "",
    remindAt: note.remindAt ?? 0
  }
}

// Поля, которыми версии реально различаются (только имена,
// без содержимого) — для диагностического журнала.
export function noteDiffFields(a: Note, b: Note): string[] {
  const x = noteParts(a) as Record<string, unknown>
  const y = noteParts(b) as Record<string, unknown>
  const fields = Object.keys(x).filter(
    key => JSON.stringify(x[key]) !== JSON.stringify(y[key])
  )
  const ocrDiffer = a.images.some(image => {
    const other = b.images.find(entry => entry.id === image.id)
    return Boolean(other && image.ocr && other.ocr &&
      image.ocr !== other.ocr)
  })
  if (ocrDiffer) fields.push("ocr")
  return fields
}

function sameNoteContent(a: Note, b: Note): boolean {
  if (noteDiffFields(a, b).length) return false
  // Ссылки на объекты вложений сравниваем только когда есть у
  // обеих сторон: отсутствующий hash/objectId — ленивая
  // загрузка, а не правка; разные hash при одном id — правка.
  const refsDiffer = (
    left: { id: string; hash?: string; objectId?: string }[],
    right: { id: string; hash?: string; objectId?: string }[]
  ) => left.some(item => {
    const other = right.find(entry => entry.id === item.id)
    return Boolean(other && (
      (item.hash && other.hash && item.hash !== other.hash) ||
      (item.objectId && other.objectId &&
        item.objectId !== other.objectId)
    ))
  })
  return !refsDiffer(a.images, b.images) &&
    !refsDiffer(a.files ?? [], b.files ?? [])
}

// Идентичные версии сливаем без потерь: основа — более свежая,
// но OCR и ссылки на объекты берём с любой стороны, где есть.
function mergeIdentical(local: Note, remote: Note): Note {
  const newer = local.updated >= remote.updated ? local : remote
  const older = newer === local ? remote : local
  const fill = <T extends { id: string }>(items: T[], from: T[]): T[] =>
    items.map(item => {
      const other = from.find(entry => entry.id === item.id)
      return other ? { ...other, ...item } : item
    })
  // Поля, которых нет у свежей версии (ocr, objectId, thumb),
  // подтягиваем из второй: spread выше кладёт older под newer,
  // но undefined в newer перекрыл бы значение — чистим.
  const images = fill(newer.images, older.images).map(image => {
    const other = older.images.find(entry => entry.id === image.id)
    if (!other) return image
    const merged = { ...image }
    for (const key of Object.keys(other) as (keyof typeof other)[]) {
      if (merged[key] === undefined && other[key] !== undefined) {
        ;(merged as Record<string, unknown>)[key] = other[key]
      }
    }
    return merged
  })
  return {
    ...newer,
    images,
    files: newer.files?.length ? fill(newer.files, older.files ?? []) : older.files,
    created: Math.min(local.created, remote.created)
  }
}

export function mergeNotes(
  base: Record<string, { hash: string }>,
  local: Note[],
  localHashes: Record<string, string>,
  remote: Note[],
  remoteHashes: Record<string, string>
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
    } else if (sameNoteContent(localNote, remoteNote)) {
      // Ложный конфликт: содержимое идентично, разошлись только
      // updated/служебные поля. Молча берём более свежую версию,
      // владелец ничего не выбирает.
      merged.push(mergeIdentical(localNote, remoteNote))
    } else {
      conflicts.push({
        noteId: id,
        local: localNote,
        remote: remoteNote,
        signature: id + ":" + localHash + ":" + remoteHash
      })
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
      notes.push({
        ...conflict.remote,
        id: uuid(),
        title:
          (conflict.remote.title || "Без названия") +
          " (конфликт, " + date + ")",
        // Новые id картинок: ссылки objectId сохраняются, карты
        // вложений persistV2 пересоберёт по новым id.
        images: conflict.remote.images.map(image => ({
          ...image,
          id: uuid()
        }))
      })
    }
  }

  return notes
}
