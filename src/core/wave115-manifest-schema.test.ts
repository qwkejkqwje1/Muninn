// 1.0.15 п.8: инварианты схемы манифеста/header. Ровно 16
// уникальных корзин, уникальные id заметок, валидные objectId;
// битые folders/inboxKey/searches деградируют по полю, а не роняют
// открытие; header валидируется схемой при загрузке.
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  checkManifest, chunkedRootSchema, manifestPartSchema, manifestSchema
} from "./manifest-schema"

const cloud = vi.hoisted(() => ({
  store: new Map<string, Uint8Array>(),
  head: null as { manifestId: string; generation: number } | null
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
    putObject: async (id: string, _kind: string, bytes: Uint8Array) =>
      void cloud.store.set(id, bytes),
    checkObjectsExist: async (ids: string[]) =>
      new Set(ids.filter(id => cloud.store.has(id))),
    checkObjectsExistStrict: async (ids: string[]) =>
      new Set(ids.filter(id => cloud.store.has(id))),
    publishHead: async (
      _expected: string | null, manifestId: string, generation: number
    ) => void (cloud.head = { manifestId, generation }),
    publishRekey: async () => {}
  }
})

const { createVault } = await import("./crypto")
const {
  decodeManifestBytes, decryptObject, encodeManifestBytes, encryptObject,
  loadHeaderWithDigest, loadRemoteState, persistV2
} = await import("./vault-v2")
const { newNote } = await import("./models")

const password = "длинный-тестовый-пароль"
const chunks16 = Array.from({ length: 16 }, (_, i) => "chunk-" + i)
const root = {
  schemaVersion: 3, vaultId: "v", generation: 1, chunks: chunks16
}
const manifest = {
  schemaVersion: 2, vaultId: "v", generation: 1,
  notes: [{ id: "a", objectId: "obj-a", hash: "h", refs: ["att-1"] }],
  attachments: { f1: "att-1:hash" },
  thumbs: {}
}

beforeEach(() => {
  cloud.store.clear()
  cloud.head = null
})

describe("инварианты схемы манифеста (1.0.15)", () => {
  it("корень ровно с 16 уникальными корзинами проходит", () => {
    expect(checkManifest(chunkedRootSchema, root, "корень")).toBe(root)
  })

  it("корень с 15 корзинами отклоняется понятно, а не теряет заметки молча", () => {
    expect(() => checkManifest(chunkedRootSchema,
      { ...root, chunks: chunks16.slice(0, 15) }, "корень"))
      .toThrow(/Некорректный манифест.*chunks.*ровно 16/)
  })

  it("корень с дублями корзин отклоняется понятно", () => {
    const dup = [...chunks16.slice(0, 15), chunks16[0]]
    expect(() => checkManifest(chunkedRootSchema,
      { ...root, chunks: dup }, "корень"))
      .toThrow(/Некорректный манифест.*chunks.*уникальны/)
  })

  it("корзина с невалидным objectId отклоняется", () => {
    const bad = [...chunks16.slice(0, 15), "корзина с пробелами!"]
    expect(() => checkManifest(chunkedRootSchema,
      { ...root, chunks: bad }, "корень"))
      .toThrow(/Некорректный манифест/)
  })

  it("дубли id заметок в манифесте и в части отклоняются", () => {
    const dupNotes = [
      { id: "a", objectId: "obj-a", hash: "h" },
      { id: "a", objectId: "obj-b", hash: "h" }
    ]
    expect(() => checkManifest(manifestSchema,
      { ...manifest, notes: dupNotes }, "содержимое"))
      .toThrow(/Некорректный манифест.*notes.*уникальны/)
    expect(() => checkManifest(manifestPartSchema, {
      notes: dupNotes, history: {}, attachments: {}, thumbs: {}
    }, "часть")).toThrow(/Некорректный манифест.*уникальны/)
  })

  it("невалидные objectId заметки и ссылки на вложение отклоняются", () => {
    expect(() => checkManifest(manifestSchema, {
      ...manifest,
      notes: [{ id: "a", objectId: "../etc/passwd", hash: "h" }]
    }, "содержимое")).toThrow(/Некорректный манифест.*objectId/)
    expect(() => checkManifest(manifestSchema, {
      ...manifest, attachments: { f1: "не объект!:hash" }
    }, "содержимое")).toThrow(/Некорректный манифест.*attachments/)
    expect(checkManifest(manifestSchema, manifest, "содержимое"))
      .toBe(manifest)
  })
})

describe("деградация мета-полей и валидация header (1.0.15)", () => {
  it("битые folders/inboxKey/searches не роняют открытие: заметки на месте, поля пустые", async () => {
    const { session } = await createVault(password)
    const vault = {
      ...session.vault,
      notes: [newNote("живая")],
      folders: [{ path: "Папка", order: 0 }],
      searches: ["запрос"],
      inboxKey: {
        publicPem: "pem",
        wrappedPrivate: { iv: "i".repeat(16), cipher: "cipher" }
      }
    }
    await persistV2(session, vault)

    // Портим мета-поля прямо в зашифрованном манифесте на сервере.
    const manifestId = cloud.head!.manifestId
    const plain = await decodeManifestBytes(await decryptObject(
      session.key, manifestId, "manifest", cloud.store.get(manifestId)!))
    const broken = {
      ...(plain as Record<string, unknown>),
      folders: "битые папки",
      inboxKey: { broken: true },
      searches: [123],
      widgetKey: "битый",
      widgetCommands: "битые",
      sectionPrefs: 42
    }
    cloud.store.set(manifestId, await encryptObject(
      session.key, manifestId, "manifest",
      await encodeManifestBytes(broken)))

    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.notes.map(n => n.body)).toEqual(["живая"])
    expect(loaded.vault.folders).toEqual([])
    expect(loaded.vault.inboxKey).toBeUndefined()
    expect(loaded.vault.searches).toBeUndefined()
    expect(loaded.vault.widgetKey).toBeUndefined()
    expect(loaded.vault.sectionPrefs).toBeUndefined()
  })

  it("целые folders/inboxKey/searches открываются как раньше", async () => {
    const { session } = await createVault(password)
    await persistV2(session, {
      ...session.vault,
      notes: [newNote("x")],
      folders: [{ path: "Папка", order: 0 }],
      searches: ["запрос"],
      inboxKey: {
        publicPem: "pem",
        wrappedPrivate: { iv: "i".repeat(16), cipher: "cipher" }
      }
    })
    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.folders).toEqual([{ path: "Папка", order: 0 }])
    expect(loaded.vault.searches).toEqual(["запрос"])
    expect(loaded.vault.inboxKey?.publicPem).toBe("pem")
  })

  it("битый header отклоняется схемой при загрузке понятной ошибкой", async () => {
    const { session } = await createVault(password)
    cloud.head = { manifestId: "manifest-1", generation: 1 }
    const enc = new TextEncoder()

    cloud.store.set("header", enc.encode(JSON.stringify({
      format: "muninn-v1", vaultId: "не-uuid", revision: 1,
      kdf: "Argon2id", iterations: 1, salt: "короткая",
      passwordBox: { iv: "x", cipher: "y" },
      recoveryBox: { iv: "x", cipher: "y" },
      dataBox: { iv: "x", cipher: "y" }
    })))
    await expect(loadHeaderWithDigest())
      .rejects.toThrow(/Некорректный заголовок хранилища.*vaultId/)

    cloud.store.set("header", enc.encode("это не json"))
    await expect(loadHeaderWithDigest())
      .rejects.toThrow(/Некорректный заголовок хранилища.*JSON/)

    cloud.store.set("header",
      enc.encode(JSON.stringify(session.envelope)))
    const loaded = await loadHeaderWithDigest()
    expect(loaded?.header.vaultId).toBe(session.vault.id)
    expect(loaded?.digest).toHaveLength(64)
  })
})
