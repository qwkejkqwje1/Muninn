// Проверка расшифрованного манифеста до того, как по нему пойдёт
// код. Схемы намеренно нестрогие к лишним полям (looseObject) и к
// необязательным: манифесты всех прежних версий должны открываться.
import { z } from "zod"

const id = z.string().min(1)
const refs = z.record(z.string(), z.string())
const entry = z.looseObject({
  id,
  objectId: id,
  hash: z.string(),
  at: z.number().optional(),
  refs: z.array(z.string()).optional()
})
const head = {
  vaultId: id,
  generation: z.number().int().min(0),
  deviceId: z.string().optional()
}

export const manifestSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(2),
  notes: z.array(entry),
  attachments: refs,
  thumbs: refs.optional()
})

export const chunkedRootSchema = z.looseObject({
  ...head,
  schemaVersion: z.literal(3),
  chunks: z.array(id).min(1).max(16)
})

export const manifestPartSchema = z.looseObject({
  notes: z.array(entry),
  history: z.record(z.string(), z.unknown()),
  attachments: refs,
  thumbs: refs
})

// Возвращает исходный объект, а не копию схемы.
export function checkManifest<T>(
  schema: z.ZodType, value: unknown, what: string
): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new Error(
      "Некорректный манифест облачного хранилища (" + what + ", поле " +
      (result.error.issues[0]?.path.join(".") || "корень") + ").")
  }
  return value as T
}
