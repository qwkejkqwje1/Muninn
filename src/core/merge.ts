import type { Note } from "./models"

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
