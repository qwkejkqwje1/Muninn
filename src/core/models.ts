import * as z from "zod/mini"

import { tasksFromNote } from "./tasks"

export { tasksFromNote }

// 0.7: zod/mini вместо полного zod — те же границы валидации,
// заметно легче стартовый бандл. Хелперы повторяют прежние цепочки.
const str = (max: number) => z.string().check(z.maxLength(max))
const arr = <T extends z.ZodMiniType>(item: T, max: number) =>
  z.array(item).check(z.maxLength(max))
const intMin = (min: number) => z.int().check(z.minimum(min))
const intRange = (min: number, max: number) =>
  z.int().check(z.minimum(min), z.maximum(max))

export const pageSchema = z.enum([
  "home",
  "cards",
  "feed",
  "tasks"
])

const base64Data = str(3000000)
  .check(z.regex(/^[A-Za-z0-9+/]*={0,2}$/))

// 0.1.6: полный размер может отсутствовать в памяти до ленивой
// загрузки; тогда обязательна ссылка objectId на зашифрованный
// объект. Все новые поля опциональны, хранилище 0.1.5 открывается
// без миграции, а резервная копия с data читается старым клиентом.
export const imageSchema = z.object({
  id: z.uuid(),
  name: str(255),
  type: z.enum([
    "image/png",
    "image/jpeg",
    "image/webp"
  ]),
  data: z.optional(base64Data),
  objectId: z.optional(z.uuid()),
  thumbObjectId: z.optional(z.uuid()),
  thumbType: z.optional(z.literal("image/webp")),
  thumb: z.optional(base64Data),
  size: z.optional(intMin(0)),
  hash: z.optional(str(100)),
  thumbHash: z.optional(str(100)),
  ocr: z.optional(str(20000))
}).check(z.refine(
  image => Boolean(image.data || image.objectId),
  { message: "У изображения нет данных и ссылки на объект." }
))

export const fileAttachmentSchema = z.object({
  id: z.uuid(),
  name: str(255),
  type: str(128),
  size: intRange(0, 15_000_000),
  data: z.optional(str(22_000_000)),
  objectId: z.optional(z.uuid()),
  hash: z.optional(str(128))
})

export type FileAttachment = z.output<typeof fileAttachmentSchema>

export const noteSchema = z.object({
  id: z.uuid(),
  title: str(300),
  body: str(1000000),
  folder: str(100),
  tags: arr(str(100), 100),
  images: arr(imageSchema, 10),
  files: z.optional(arr(fileAttachmentSchema, 10)),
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
  pattern: z.optional(z.enum(["dots", "lines", "grid", "diagonal", "waves"])),
  remindAt: z.optional(z.int().check(z.positive())),
  created: intMin(0),
  updated: intMin(0)
})

// Реестр папок: пустые папки, цвет, порядок. Путь заметки остаётся
// источником правды, реестр лишь дополняет его.
export const folderMetaSchema = z.object({
  path: z.string().check(z.minLength(1), z.maxLength(1200)),
  color: z.optional(z.enum([
    "default", "violet", "blue", "green", "amber", "rose"
  ])),
  order: z.optional(intRange(0, 100000))
})

export const inboxKeySchema = z.object({
  publicPem: str(4096),
  wrappedPrivate: z.object({
    iv: str(32),
    cipher: str(8192)
  })
})

// 0.6.43: ключ виджета задач (Pogodel) — случайные 32 байта,
// завёрнутые в vaultKey как inboxKey.wrappedPrivate. Сам ключ
// знает только клиент Muninn и конфиг виджета на ПК владельца.
export const widgetKeySchema = z.object({
  wrapped: z.object({
    iv: str(32),
    cipher: str(256)
  })
})

// Верхняя граница хранилища: схема, persistV2 и loadRemoteState
// проверяют её до работы с заметками, а не после загрузки всех.
export const MAX_NOTES = 20000

export const vaultSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.uuid(),
  notes: arr(noteSchema, MAX_NOTES),
  folders: z._default(arr(folderMetaSchema, 3000), []),
  inboxKey: z.optional(inboxKeySchema),
  widgetKey: z.optional(widgetKeySchema),
  // Последние применённые команды виджета: дедуп по commandId.
  widgetCommands: z.optional(arr(str(128), 200)),
  searches: z.optional(arr(str(300), 30)),
  sectionPrefs: z.optional(z.object({
    order: z.optional(arr(z.string(), 2000)),
    icons: z.optional(z.record(z.string(), str(30))),
    sort: z.optional(z.enum(["alpha", "count", "custom"])),
    // 1.0.12: пустые разделы, ярлыки разделов внутри папок
    // (раздел -> папка) и цвета, перенесённые из папок.
    // Старый клиент эти поля при сохранении срезает (zod object
    // без loose), поэтому второе устройство надо обновлять.
    empty: z.optional(arr(str(1200), 3000)),
    parents: z.optional(z.record(z.string(), str(1200))),
    colors: z.optional(z.record(z.string(), str(30)))
  }))
})

export type FolderEntry = z.output<typeof folderMetaSchema>

export type Note = z.output<typeof noteSchema>
export type Vault = z.output<typeof vaultSchema>
export type ImageData = z.output<typeof imageSchema>
export type StartPage = z.output<typeof pageSchema>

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

