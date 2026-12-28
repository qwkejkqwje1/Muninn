// Проверка расшифрованного манифеста до того, как по нему пойдёт
// код. Схемы намеренно нестрогие к лишним полям (looseObject) и к
// необязательным: манифесты всех прежних версий должны открываться.
//
// 1.0.15: инварианты, нарушение которых раньше тихо теряло данные:
// ровно 16 уникальных корзин в корне v3, уникальные id заметок,
// валидные objectId (тот же алфавит, что OBJECT_ID воркера).
// Битые folders/inboxKey/searches сюда не входят: они деградируют
// по полю в loadRemoteState, а не роняют открытие целиком.
import * as z from "zod/mini"
import { MANIFEST_CHUNKS } from "./manifest-chunks"

const id = z.string().check(z.minLength(1))
// objectId объектов: UUID из deriveObjectId/randomUUID; воркер
// принимает /^[A-Za-z0-9-]{1,80}$/ — клиент требует то же, чтобы
// ссылка с мусором не уехала в запросы и не маскировалась под
// «объект отсутствует».
export const OBJECT_ID_PATTERN = /^[A-Za-z0-9-]{1,80}$/
const objectId = z.string().check(z.regex(OBJECT_ID_PATTERN))
// Ссылка на вложение в манифесте: "objectId:hash" (hash может быть
// "unknown" у старых манифестов без хэша).
const ref = z.string().check(
  z.regex(/^[A-Za-z0-9-]{1,80}:/))
const refs = z.record(z.string(), ref)

const uniqueNoteIds = <T extends { id: string }[]>(notes: T) =>
  new Set(notes.map(n => n.id)).size === notes.length

const entry = z.looseObject({
  id,
  objectId,
  hash: z.string(),
  at: z.optional(z.number()),
  persistedAt: z.optional(z.number()),
  refs: z.optional(z.array(objectId))
})
const notes = z.array(entry).check(z.refine(uniqueNoteIds, {
  message: "id заметок в манифесте должны быть уникальны"
}))
const head = {
  vaultId: id,
  generation: z.int().check(z.minimum(0)),
  deviceId: z.optional(z.string())
}

export const manifestSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(2),
  notes,
  attachments: refs,
  thumbs: z.optional(refs)
})

export const chunkedRootSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(3),
  chunks: z.array(objectId).check(
    z.length(MANIFEST_CHUNKS,
      "ожидается ровно " + MANIFEST_CHUNKS + " корзин манифеста"),
    z.refine(
      chunks => new Set(chunks).size === chunks.length,
      { message: "корзины манифеста должны быть уникальны" }))
})

export const manifestPartSchema = z.looseObject({
  notes,
  history: z.record(z.string(), z.unknown()),
  attachments: refs,
  thumbs: refs
})

// Возвращает исходный объект, а не копию схемы.
interface ManifestCheck {
  safeParse(value: unknown): {
    success: boolean
    error?: { issues: { path: PropertyKey[]; message?: string }[] }
  }
}

export function checkManifest<T>(
  schema: ManifestCheck, value: unknown, what: string
): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error?.issues[0]
    throw new Error(
      "Некорректный манифест облачного хранилища (" + what + ", поле " +
      (issue?.path.join(".") || "корень") +
      (issue?.message ? ": " + issue.message : "") + ").")
  }
  return value as T
}
