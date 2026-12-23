import { z } from "zod"

import { tasksFromNote } from "./tasks"

export { tasksFromNote }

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
  thumbHash: z.string().max(100).optional(),
  ocr: z.string().max(20000).optional()
}).refine(
  image => Boolean(image.data || image.objectId),
  { message: "У изображения нет данных и ссылки на объект." }
)

export const fileAttachmentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(255),
  type: z.string().max(128),
  size: z.number().int().min(0).max(15_000_000),
  data: z.string().max(22_000_000).optional(),
  objectId: z.string().uuid().optional(),
  hash: z.string().max(128).optional()
})

export type FileAttachment = z.infer<typeof fileAttachmentSchema>

export const noteSchema = z.object({
  id: z.string().uuid(),
  title: z.string().max(300),
  body: z.string().max(1000000),
  folder: z.string().max(100),
  tags: z.array(z.string().max(100)).max(100),
  images: z.array(imageSchema).max(10),
  files: z.array(fileAttachmentSchema).max(10).optional(),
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
  pattern: z.enum(["dots", "lines", "grid", "diagonal", "waves"]).optional(),
  remindAt: z.number().int().positive().optional(),
  created: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative()
})

// Реестр папок: пустые папки, цвет, порядок. Путь заметки остаётся
// источником правды, реестр лишь дополняет его.
export const folderMetaSchema = z.object({
  path: z.string().min(1).max(1200),
  color: z.enum([
    "default", "violet", "blue", "green", "amber", "rose"
  ]).optional(),
  order: z.number().int().nonnegative().max(100000).optional()
})

export const inboxKeySchema = z.object({
  publicPem: z.string().max(4096),
  wrappedPrivate: z.object({
    iv: z.string().max(32),
    cipher: z.string().max(8192)
  })
})

// 0.6.43: ключ виджета задач (Pogodel) — случайные 32 байта,
// завёрнутые в vaultKey как inboxKey.wrappedPrivate. Сам ключ
// знает только клиент Muninn и конфиг виджета на ПК владельца.
export const widgetKeySchema = z.object({
  wrapped: z.object({
    iv: z.string().max(32),
    cipher: z.string().max(256)
  })
})

// Верхняя граница хранилища: схема, persistV2 и loadRemoteState
// проверяют её до работы с заметками, а не после загрузки всех.
export const MAX_NOTES = 20000

export const vaultSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().uuid(),
  notes: z.array(noteSchema).max(MAX_NOTES),
  folders: z.array(folderMetaSchema).max(3000).default([]),
  inboxKey: inboxKeySchema.optional(),
  widgetKey: widgetKeySchema.optional(),
  // Последние применённые команды виджета: дедуп по commandId.
  widgetCommands: z.array(z.string().max(128)).max(200).optional(),
  searches: z.array(z.string().max(300)).max(30).optional(),
  sectionPrefs: z.object({
    order: z.array(z.string()).max(2000).optional(),
    icons: z.record(z.string(), z.string().max(30)).optional(),
    sort: z.enum(["alpha", "count", "custom"]).optional()
  }).optional()
})

export type FolderEntry = z.infer<typeof folderMetaSchema>

export type Note = z.infer<typeof noteSchema>
export type Vault = z.infer<typeof vaultSchema>
export type ImageData = z.infer<typeof imageSchema>
export type StartPage = z.infer<typeof pageSchema>

export function emptyVault(): Vault {
  return {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    notes: [],
    folders: []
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
  if (n.title.trim()) return n.title.trim()
  for (const line of n.body.split("\n")) {
    const cleaned = line
      .replace(/!?\[[^\]]*\]\(muninn-img:[^)]+\)/gi, "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_all, alt: string) =>
        /^(image|photo|picture|img|фото|картинка|изображение)$/i.test(alt.trim())
          ? ""
          : alt)
      .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .trim()
    if (cleaned) return cleaned.slice(0, 70)
  }
  return "Без названия"
}

