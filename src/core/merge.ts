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

// Смысловое равенство версий (0.6.44): хэш payload включает
// updated и служебные поля, поэтому одно и то же содержимое,
// сохранённое на двух устройствах в разные миллисекунды,
// давало ложный конфликт с идентичными версиями на экране.
// Сравниваем содержимое: без updated, теги — как множество,
// вложения — по id, маркеры задач в теле не видны владельцу
// и генерируются каждым устройством свои.
function sameNoteContent(a: Note, b: Note): boolean {
  // Быстрый путь массового случая: тела равны байт-в-байт —
  // маркеры не парсим, иначе ~1700 заметок тормозят слияние.
  if (a.body !== b.body &&
    stripTaskMarkers(a.body) !== stripTaskMarkers(b.body)) {
    return false
  }
  const norm = (note: Note) => JSON.stringify({
    title: note.title,
    folder: note.folder,
    tags: [...note.tags].sort(),
    images: note.images
      .map(image => ({
        id: image.id,
        name: image.name,
        type: image.type,
        ocr: image.ocr ?? ""
      }))
      .sort((x, y) => x.id.localeCompare(y.id)),
    files: (note.files ?? [])
      .map(file => ({
        id: file.id,
        name: file.name,
        type: file.type,
        size: file.size
      }))
      .sort((x, y) => x.id.localeCompare(y.id)),
    color: note.color,
    pinned: note.pinned,
    archived: note.archived,
    deleted: note.deleted,
    pattern: note.pattern ?? "",
    remindAt: note.remindAt ?? 0,
    created: note.created
  })
  if (norm(a) !== norm(b)) return false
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
      merged.push(
        localNote.updated >= remoteNote.updated
          ? localNote
          : remoteNote
      )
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
