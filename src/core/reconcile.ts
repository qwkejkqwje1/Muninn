import type { V2State } from "./crypto"
import { mergeFields, mergeNotes, type MergeResult } from "./merge"
import type { Note } from "./models"
import {
  loadNoteObject, notePayloadHash, type RemoteState
} from "./vault-v2"

// Слияние локальных заметок с облаком после 409. Общий предок
// скачивается только для заметок, изменённых с обеих сторон.
export async function reconcile(
  key: CryptoKey,
  base: V2State | undefined,
  local: Note[],
  remote: RemoteState
): Promise<MergeResult> {
  const localHashes: Record<string, string> = {}
  for (const note of local) {
    localHashes[note.id] = await notePayloadHash(note)
  }

  const merge = (baseNotes?: ReadonlyMap<string, Note>) => mergeNotes(
    base?.noteObjects ?? {}, local, localHashes,
    remote.vault.notes, remote.remoteHashes, baseNotes,
    new Set(remote.state.damaged?.map(d => d.entry.id)))

  const first = merge()
  if (!first.conflicts.length) return first

  const baseNotes = new Map<string, Note>()
  await Promise.all(first.conflicts.map(async ({ noteId }) => {
    const entry = base?.noteObjects[noteId]
    if (!entry) return
    try {
      baseNotes.set(noteId, await loadNoteObject(key, entry.objectId))
    } catch {
      // Предок недоступен: выбор останется за владельцем.
    }
  }))
  return baseNotes.size ? merge(baseNotes) : first
}

// Сохранение из открытого редактора. Пока он открыт, слияние могло
// принести в заметку чужие поля, а черновик о них не знает: пишем
// только то, что изменил редактор. base — версия, которую он видел.
// Если одно поле изменено по-разному, чужая версия остаётся копией.
export function rebaseDraft(
  base: Note | undefined, draft: Note, current: Note | undefined,
  date: string
): { note: Note; copy?: Note } {
  if (!current || !base || current === base) return { note: draft }
  const merged = mergeFields(base, draft, current)
  if (merged) return { note: { ...merged, updated: draft.updated } }
  if (current.deleted) return { note: draft }
  return {
    note: draft,
    copy: {
      ...current,
      id: crypto.randomUUID(),
      // Схема допускает заголовок до 300 символов.
      title: (current.title || "Без названия").slice(0, 260) +
        " (конфликт, " + date + ")"
    }
  }
}
