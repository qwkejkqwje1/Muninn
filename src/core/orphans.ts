import type { V2State } from "./crypto"
import type { Vault } from "./models"
import { historyObjectIds } from "./history"

export interface ObjectMeta {
  id: string
  kind: string
  size: number
  created: number
}

export interface OrphanPlan {
  deleteIds: string[]
  bytes: number
}

// Объекты текущей версии хранилища (без истории). Единый список для
// чистки и для отчёта: всё, чего здесь и в истории нет, считается мусором.
export function currentObjectIds(state: V2State, vault: Vault): Set<string> {
  if (!state.manifestId) {
    throw new Error("Нет активного манифеста: сборка мусора запрещена.")
  }

  if (state.damaged?.length) {
    throw new Error("Есть повреждённые заметки: сборка мусора запрещена.")
  }

  const live = new Set<string>([
    "header",
    state.manifestId,
    ...(state.chunks ?? []),
    ...Object.values(state.noteObjects).flatMap(
      note => [note.objectId, ...(note.refs ?? [])])
  ])
  // Карта attachments манифеста 0.1.5 могла удерживать удалённые
  // картинки, поэтому идём от заметок, а карту берём запасной ссылкой.
  const keep = (id: string, objectId?: string) => {
    if (objectId) live.add(objectId)
    const ref = state.attachments[id]
    if (ref) live.add(ref.split(":")[0])
  }

  for (const note of vault.notes) {
    for (const image of note.images) {
      keep(image.id, image.objectId)
      if (image.thumbObjectId) live.add(image.thumbObjectId)
    }
    // До 0.6.66 файлы здесь не учитывались и чистка могла их удалить.
    for (const file of note.files ?? []) keep(file.id, file.objectId)
  }
  return live
}

export function findOrphans(
  state: V2State,
  vault: Vault,
  objects: ObjectMeta[],
  // 1.0.31: объекты точек восстановления за 30 дней — не мусор,
  // даже если текущее состояние на них уже не ссылается.
  protectedIds?: Set<string>
): OrphanPlan {
  const live = currentObjectIds(state, vault)
  // Версии заметок и их вложения — не мусор.
  for (const id of historyObjectIds(state.history)) live.add(id)
  for (const id of protectedIds ?? []) live.add(id)

  const garbage = objects.filter(object => !live.has(object.id))

  return {
    deleteIds: garbage.map(object => object.id),
    bytes: garbage.reduce((sum, object) => sum + object.size, 0)
  }
}
