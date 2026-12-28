// 1.0.15 п.2: проверка referenced-объектов перед publish.
// Объект, удалённый между сохранениями (GC другого устройства),
// перезаливается из локальных данных, а не публикуется ссылка в
// никуда; невосстановимое останавливает публикацию.
import { beforeEach, describe, expect, it, vi } from "vitest"

const cloud = vi.hoisted(() => ({
  store: new Map<string, Uint8Array>(),
  head: null as { manifestId: string; generation: number } | null,
  puts: [] as { id: string; kind: string }[],
  publishCount: 0,
  existsMode: "store" as "store" | "404" | "500",
  dropManifestOnce: false
}))

vi.mock("./cloud-client", () => {
  class CloudError extends Error {
    constructor(
      message: string,
      public readonly code: string,
      public readonly status: number
    ) {
      super(message)
      this.name = "CloudError"
    }
  }
  return {
    CloudError,
    getHead2: async () => ({
      exists: Boolean(cloud.head),
      manifestId: cloud.head?.manifestId ?? null,
      generation: cloud.head?.generation ?? null,
      savedAt: null
    }),
    getObject: async (id: string) => {
      const bytes = cloud.store.get(id)
      if (!bytes) throw new CloudError("нет объекта", "NOT_FOUND", 404)
      return bytes
    },
    putObject: async (id: string, kind: string, bytes: Uint8Array) => {
      cloud.puts.push({ id, kind })
      cloud.store.set(id, bytes)
      // GC успела стереть манифест между заливкой и проверкой.
      if (kind === "manifest" && cloud.dropManifestOnce) {
        cloud.dropManifestOnce = false
        cloud.store.delete(id)
      }
    },
    checkObjectsExist: async (ids: string[]) =>
      new Set(ids.filter(id => cloud.store.has(id))),
    checkObjectsExistStrict: async (ids: string[]) => {
      if (cloud.existsMode === "404")
        throw new CloudError("Метод API не найден.", "NOT_FOUND", 404)
      if (cloud.existsMode === "500")
        throw new CloudError("Ошибка сервера.", "SERVER_ERROR", 500)
      return new Set(ids.filter(id => cloud.store.has(id)))
    },
    publishHead: async (
      _expected: string | null, manifestId: string, generation: number
    ) => {
      cloud.publishCount++
      cloud.head = { manifestId, generation }
    },
    publishRekey: async () => {}
  }
})

const { base64, createVault } = await import("./crypto")
const { loadRemoteState, persistV2 } = await import("./vault-v2")
const { newNote } = await import("./models")
const { chunking } = await import("./manifest-chunks")

const password = "длинный-тестовый-пароль"

beforeEach(() => {
  cloud.store.clear()
  cloud.head = null
  cloud.puts = []
  cloud.publishCount = 0
  cloud.existsMode = "store"
  cloud.dropManifestOnce = false
  chunking.minNotes = 500
})

describe("referenced-объекты перед publish (1.0.15)", () => {
  it("корзина манифеста, удалённая между сохранениями, перезаливается", async () => {
    chunking.minNotes = 40
    const { session } = await createVault(password)
    const notes = Array.from({ length: 60 }, (_, i) => newNote("n" + i))
    const saved = await persistV2(session, { ...session.vault, notes })
    expect(saved.v2!.chunks).toHaveLength(16)

    // Корзину стёрли, правок нет: без проверки publish сослался бы
    // на отсутствующую корзину и хранилище не открылось бы нигде.
    const victim = saved.v2!.chunks![3]
    cloud.store.delete(victim)
    cloud.puts = []
    const again = await persistV2(saved, saved.vault)
    expect(cloud.store.has(victim)).toBe(true)
    expect(cloud.puts.map(p => p.id)).toContain(victim)
    expect(again.v2!.chunks).toEqual(saved.v2!.chunks)

    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.notes).toHaveLength(60)
  })

  it("манифест, удалённый сразу после заливки, перезаливается до publish", async () => {
    const { session } = await createVault(password)
    cloud.dropManifestOnce = true
    const saved = await persistV2(
      session, { ...session.vault, notes: [newNote("целая")] })
    expect(cloud.puts.filter(p => p.kind === "manifest")).toHaveLength(2)
    expect(cloud.store.has(cloud.head!.manifestId)).toBe(true)
    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.notes[0].body).toBe("целая")
    expect(saved.v2!.manifestId).toBe(cloud.head!.manifestId)
  })

  it("объект неизменённой заметки, удалённый между сохранениями, перезаливается", async () => {
    const { session } = await createVault(password)
    const notes = [newNote("первая"), newNote("вторая")]
    const saved = await persistV2(session, { ...session.vault, notes })
    const victim = saved.v2!.noteObjects[notes[1].id].objectId
    cloud.store.delete(victim)
    await persistV2(saved, saved.vault)
    expect(cloud.store.has(victim)).toBe(true)
    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.notes.map(n => n.body).sort())
      .toEqual(["вторая", "первая"])
  })

  it("вложение без байтов в памяти останавливает публикацию, а не оставляет битую ссылку", async () => {
    const { session } = await createVault(password)
    const note = {
      ...newNote("с файлом"),
      files: [{
        id: crypto.randomUUID(),
        name: "doc.txt",
        type: "text/plain",
        size: 1,
        data: base64(new Uint8Array([7]))
      }]
    }
    const saved = await persistV2(session, { ...session.vault, notes: [note] })
    const attachmentId = saved.vault.notes[0].files![0].objectId!
    cloud.store.delete(attachmentId)
    const headBefore = cloud.head
    const publishesBefore = cloud.publishCount
    await expect(persistV2(saved, saved.vault))
      .rejects.toThrow(/Отсутствует в облаке.*doc\.txt/)
    // Голова не двинулась: битой ссылки в опубликованном манифесте нет.
    expect(cloud.head).toBe(headBefore)
    expect(cloud.publishCount).toBe(publishesBefore)
  })

  it("старый воркер без /objects/exists не ломает сохранение", async () => {
    const { session } = await createVault(password)
    cloud.existsMode = "404"
    await persistV2(session, { ...session.vault, notes: [newNote("x")] })
    expect(cloud.publishCount).toBe(1)
  })

  it("сбой проверки exists останавливает публикацию понятной ошибкой", async () => {
    const { session } = await createVault(password)
    cloud.existsMode = "500"
    await expect(persistV2(
      session, { ...session.vault, notes: [newNote("x")] }))
      .rejects.toThrow(/Не удалось проверить объекты/)
    expect(cloud.publishCount).toBe(0)
  })
})
