import { z } from "zod"

export const pageSchema = z.enum([
  "home",
  "cards",
  "feed",
  "tasks"
])

const base64Data = z.string().max(3000000)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/)

// 0.1.6: полный размер может отсутствовать в памяти до ленивой
// загрузки; тогда обязательна ссылка objectId на зашифрованный
// объект. Все новые поля опциональны, хранилище 0.1.5 открывается
// без миграции, а резервная копия с data читается старым клиентом.
export const imageSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(255),
  type: z.enum([
    "image/png",
    "image/jpeg",
    "image/webp"
  ]),
  data: base64Data.optional(),
  objectId: z.string().uuid().optional(),
  thumbObjectId: z.string().uuid().optional(),
  thumbType: z.literal("image/webp").optional(),
  thumb: base64Data.optional(),
  size: z.number().int().nonnegative().optional(),
  hash: z.string().max(100).optional(),
  thumbHash: z.string().max(100).optional()
}).refine(
  image => Boolean(image.data || image.objectId),
  { message: "У изображения нет данных и ссылки на объект." }
)

export const noteSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(300),
  body: z.string().max(1000000),
  folder: z.string().max(100),
  tags: z.array(z.string().max(100)).max(100),
  images: z.array(imageSchema).max(10),
  color: z.enum([
    "default",
    "violet",
    "blue",
    "green",
    "amber",
    "rose"
  ]),
  pinned: z.boolean(),
  archived: z.boolean(),
  deleted: z.boolean(),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative()
})

export const vaultSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().uuid(),
  notes: z.array(noteSchema).max(20000)
})

export type Note = z.infer<typeof noteSchema>
export type Vault = z.infer<typeof vaultSchema>
export type ImageData = z.infer<typeof imageSchema>
export type StartPage = z.infer<typeof pageSchema>

export function emptyVault(): Vault {
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    notes: []
  }
}

export function newNote(body = ""): Note {
  const now = Date.now()

  return {
    id: crypto.randomUUID(),
    title: "",
    body,
    folder: "Входящие",
    tags: [],
    images: [],
    color: "default",
    pinned: false,
    archived: false,
    deleted: false,
    created: now,
    updated: now
  }
}

export function noteTitle(n: Note): string {
  return n.title.trim()
    || n.body.split("\n")[0].slice(0, 70)
    || "Без названия"
}

export function tasksFromNote(n: Note) {
  const result: {
    id: string
    noteId: string
    line: number
    title: string
    done: boolean
  }[] = []

  let fenced = false

  n.body.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced
      return
    }

    if (fenced) return

    const m = line.match(
      /^\s*[-*+] \[([ xX])\]\s+(.+)$/
    )

    if (!m) return

    result.push({
      id: n.id + ":" + i,
      noteId: n.id,
      line: i,
      title: m[2],
      done: m[1].toLowerCase() === "x"
    })
  })

  return result
}
