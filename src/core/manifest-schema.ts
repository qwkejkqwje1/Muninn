// Проверка расшифрованного манифеста до того, как по нему пойдёт
// код. Схемы намеренно нестрогие к лишним полям (looseObject) и к
// необязательным: манифесты всех прежних версий должны открываться.
import * as z from "zod/mini"

const id = z.string().check(z.minLength(1))
const refs = z.record(z.string(), z.string())
const entry = z.looseObject({
  id,
  objectId: id,
  hash: z.string(),
  at: z.optional(z.number()),
  refs: z.optional(z.array(z.string()))
})
const head = {
  vaultId: id,
  generation: z.int().check(z.minimum(0)),
  deviceId: z.optional(z.string())
}

export const manifestSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(2),
  notes: z.array(entry),
  attachments: refs,
  thumbs: z.optional(refs)
})

export const chunkedRootSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(3),
  chunks: z.array(id).check(z.minLength(1), z.maxLength(16))
})

export const manifestPartSchema = z.looseObject({
  notes: z.array(entry),
  history: z.record(z.string(), z.unknown()),
  attachments: refs,
  thumbs: refs
})

// Возвращает исходный объект, а не копию схемы.
interface ManifestCheck {
  safeParse(value: unknown): {
    success: boolean
    error?: { issues: { path: PropertyKey[] }[] }
  }
}

export function checkManifest<T>(
  schema: ManifestCheck, value: unknown, what: string
): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new Error(
      "Некорректный манифест облачного хранилища (" + what + ", поле " +
      (result.error?.issues[0]?.path.join(".") || "корень") + ").")
  }
  return value as T
}
