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

// Чистое вычисление мусора: живы header, текущий манифест, объекты
// заметок из состояния и все вложения/миниатюры, на которые ссылается
// текущее хранилище. Карта attachments манифеста 0.1.5 могла удерживать
// удалённые картинки, поэтому живые вложения берём из заметок, а карту
// используем только как запасную ссылку для существующих картинок.
export function findOrphans(
  state: V2State,
  vault: Vault,
  objects: ObjectMeta[]
): OrphanPlan {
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
    ...Object.values(state.noteObjects).map(note => note.objectId),
    // Версии заметок и их вложения — не мусор.
    ...historyObjectIds(state.history)
  ])

  for (const note of vault.notes) {
    for (const image of note.images) {
      if (image.objectId) live.add(image.objectId)
      if (image.thumbObjectId) live.add(image.thumbObjectId)

      const attachment = state.attachments[image.id]
      if (attachment) live.add(attachment.split(":")[0])
    }
  }

  const garbage = objects.filter(object => !live.has(object.id))

  return {
    deleteIds: garbage.map(object => object.id),
    bytes: garbage.reduce((sum, object) => sum + object.size, 0)
  }
}
