import { beforeEach, expect, it, vi } from "vitest"
import { thumbnailSize } from "./thumbnails"
import { LRU } from "./lru"
import { findOrphans } from "./orphans"
import { base64, createVault } from "./crypto"
import { newNote, type Vault } from "./models"
import {
  encryptObject,
  openV2,
  persistV2,
  publishNew
} from "./vault-v2"
import {
  clearAttachmentCache,
  loadAttachment,
  peekAttachment
} from "./attachment-cache"

// Мок облака в памяти: те же сигнатуры, что у реального cloud-client.
const store = vi.hoisted(() => ({
  objects: new Map<string, { kind: string; bytes: Uint8Array }>(),
  head: null as { manifestId: string; generation: number } | null,
  getCalls: [] as string[],
  putCalls: [] as { id: string; kind: string }[]
}))

vi.mock("./cloud-client", () => ({
  getHead2: async () => ({
    exists: Boolean(store.head),
    manifestId: store.head?.manifestId ?? null,
    generation: store.head?.generation ?? null,
    savedAt: null
  }),
  getObject: async (id: string) => {
    store.getCalls.push(id)
    const object = store.objects.get(id)
    if (!object) throw new Error("Объект отсутствует: " + id)
    return object.bytes
  },
  putObject: async (id: string, kind: string, bytes: Uint8Array) => {
    store.putCalls.push({ id, kind })
    store.objects.set(id, { kind, bytes })
  },
  checkObjectsExist: async (ids: string[]) =>
    new Set(ids.filter(id => store.objects.has(id))),
  publishHead: async (
    _expected: string | null,
    manifestId: string,
    generation: number
  ) => {
    store.head = { manifestId, generation }
  }
}))

beforeEach(() => {
  store.objects.clear()
  store.head = null
  store.getCalls = []
  store.putCalls = []
  clearAttachmentCache()
})

it.each([
  [1280, 960, 640, 480],
  [100, 200, 100, 200],
  [1024, 2048, 320, 640],
  [1, 10000, 1, 640],
  [100, 200, 100, 200]
])("масштаб миниатюры %s × %s", (w, h, width, height) => {
  expect(thumbnailSize(w, h)).toEqual({ width, height })
})

it("отклоняет некорректный размер миниатюры", () => {
  expect(() => thumbnailSize(0, 1)).toThrow()
  expect(() => thumbnailSize(Number.NaN, 10)).toThrow()
})

it("LRU вытесняет наименее недавно прочитанное по весу", async () => {
  const cache = new LRU<string>(5)
  const put = (value: string) =>
    cache.load(value, async () => value, v => v.length)

  await put("ab")
  await put("cde")
  cache.peek("ab")
  await put("fg")

  expect(cache.peek("cde")).toBeNull()
  expect(cache.used).toBe(4)

  await put("123456")
  expect(cache.used).toBe(4)
})

it("LRU объединяет одновременные запросы", async () => {
  const cache = new LRU<number>(10)
  const fetcher = vi.fn(async () => 3)

  await Promise.all([1, 2, 3].map(() =>
    cache.load("a", fetcher, value => value)
  ))

  expect(fetcher).toHaveBeenCalledTimes(1)
})

it("LRU повторяет загрузку после сбоя", async () => {
  const cache = new LRU<number>(10)

  await expect(cache.load("a", async () => {
    throw new Error("сеть")
  }, value => value)).rejects.toThrow()

  expect(await cache.load("a", async () => 2, value => value)).toBe(2)
})

it("orphans оставляет все живые объекты", () => {
  const note = newNote("тест")
  const imageId = crypto.randomUUID()
  note.images = [{
    id: imageId,
    name: "a.webp",
    type: "image/webp",
    objectId: "image",
    thumbObjectId: "thumb"
  }]
  const vault: Vault = {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    folders: [],
    notes: [note]
  }
  const objects = ["header", "manifest", "note", "image", "thumb", "old"]
    .map(id => ({ id, kind: "note", size: 7, created: 0 }))

  expect(findOrphans(
    {
      generation: 1,
      manifestId: "manifest",
      noteObjects: { [note.id]: { objectId: "note", hash: "" } },
      attachments: { [imageId]: "image:hash" }
    },
    vault,
    objects
  )).toEqual({ deleteIds: ["old"], bytes: 7 })
})

it("orphans не работает без манифеста", () => {
  expect(() => findOrphans(
    { manifestId: null, generation: 0, noteObjects: {}, attachments: {} },
    { schemaVersion: 1, id: crypto.randomUUID(), notes: [], folders: [] },
    []
  )).toThrow()
})

it("открытие грузит миниатюру, а не оригинал; сохранение не дублирует вложения", async () => {
  const secret = "correct horse battery staple"
  const { session } = await createVault(secret)
  const data = base64(new Uint8Array([1, 2, 3]))
  const imageId = crypto.randomUUID()
  const note = newNote("с картинкой")
  note.images = [{
    id: imageId,
    name: "a.webp",
    type: "image/webp",
    data,
    thumb: data,
    thumbType: "image/webp",
    size: 3
  }]
  session.vault.notes.push(note)

  const saved = await publishNew(session)
  const savedImage = saved.vault.notes[0].images[0]
  expect(savedImage.objectId).toBeTruthy()
  expect(savedImage.thumbObjectId).toBeTruthy()

  store.getCalls = []
  const opened = await openV2(saved.envelope, secret)
  const image = opened.vault.notes[0].images[0]

  expect(image.data).toBeUndefined()
  expect(image.thumb).toBeUndefined()
  expect(store.getCalls).not.toContain(savedImage.objectId)
  // Миниатюра скачивается только при показе.
  expect(store.getCalls).not.toContain(savedImage.thumbObjectId)

  expect((await loadAttachment(opened, image)).data).toBe(data)
  expect(peekAttachment(imageId)?.data).toBe(data)

  store.putCalls = []
  await persistV2(opened, opened.vault)
  // Ничего не изменилось: загружается только новый манифест.
  expect(store.putCalls.map(call => call.kind)).toEqual(["manifest"])
})

it("читает манифест 0.1.5 без thumbs и мигрирует миниатюру при сохранении", async () => {
  const secret = "correct horse battery staple"
  const { session } = await createVault(secret)
  const data = base64(new Uint8Array([4, 5, 6, 7]))
  const imageId = crypto.randomUUID()
  const objectId = crypto.randomUUID()
  const noteObjectId = crypto.randomUUID()
  const manifestId = crypto.randomUUID()

  const note = newNote("старая заметка")
  // Payload ровно как в 0.1.5: только id/name/type/objectId.
  const payload = {
    ...note,
    images: [{
      id: imageId,
      name: "old.png",
      type: "image/png",
      objectId
    }]
  }
  const manifest = {
    schemaVersion: 2,
    vaultId: session.vault.id,
    generation: 1,
    notes: [{ id: note.id, objectId: noteObjectId, hash: "old" }],
    attachments: { [imageId]: objectId + ":hash" }
  }

  const enc = new TextEncoder()
  store.objects.set(objectId, {
    kind: "attachment",
    bytes: await encryptObject(
      session.key, objectId, "attachment",
      new Uint8Array([4, 5, 6, 7]))
  })
  store.objects.set(noteObjectId, {
    kind: "note",
    bytes: await encryptObject(
      session.key, noteObjectId, "note",
      enc.encode(JSON.stringify(payload)))
  })
  store.objects.set(manifestId, {
    kind: "manifest",
    bytes: await encryptObject(
      session.key, manifestId, "manifest",
      enc.encode(JSON.stringify(manifest)))
  })
  store.head = { manifestId, generation: 1 }

  const opened = await openV2(session.envelope, secret)
  const image = opened.vault.notes[0].images[0]
  expect(image.data).toBeUndefined()
  expect(image.thumb).toBeUndefined()
  expect(image.thumbObjectId).toBeUndefined()
  expect(image.objectId).toBe(objectId)

  const full = await loadAttachment(opened, image)
  expect(full.data).toBe(data)

  // В браузере миниатюру сгенерирует attachment-cache; здесь
  // подставляем результат генерации и проверяем сохранение.
  image.thumb = data
  image.thumbType = "image/webp"

  store.putCalls = []
  const next = await persistV2(opened, opened.vault)
  const nextImage = next.vault.notes[0].images[0]
  expect(nextImage.objectId).toBe(objectId)
  expect(nextImage.thumbObjectId).toBeTruthy()
  expect(store.putCalls.map(call => call.kind)).toContain("attachment")

  store.getCalls = []
  // Открываем по header envelope, как приложение: revision в нём
  // не меняется, generation живёт в манифесте.
  const reopened = await openV2(session.envelope, secret)
  expect(reopened.vault.notes[0].images[0].thumbObjectId).toBe(nextImage.thumbObjectId)
  expect(reopened.vault.notes[0].images[0].data).toBeUndefined()
  expect(store.getCalls).not.toContain(objectId)
})

it("ссылка на удалённое вложение вне базового манифеста не публикуется", async () => {
  const secret = "correct horse battery staple"
  const { session } = await createVault(secret)
  const saved = await publishNew(session)

  // Офлайн-правка заметки с картинкой, которой нет в базовом
  // манифесте, а объект уже удалён и собран как мусор.
  const note = newNote("офлайн-правка")
  note.images = [{
    id: crypto.randomUUID(),
    name: "gone.webp",
    type: "image/webp",
    objectId: crypto.randomUUID(),
    hash: "hash",
    size: 3
  }]
  const vault: Vault = { ...saved.vault, notes: [note] }
  await expect(persistV2(saved, vault))
    .rejects.toThrow(/Вложение отсутствует в облаке/)
  // Манифест не переключён: head прежний.
  expect(store.head?.manifestId).toBe(saved.v2?.manifestId)
})
