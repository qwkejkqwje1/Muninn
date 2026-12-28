// 1.0.15 п.3: сверка generation/vaultId между головой, манифестом
// и заголовком; watermark отката пишется после успешной загрузки и
// вместе с manifestId, а не до неё.
import { beforeEach, describe, expect, it, vi } from "vitest"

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
const { loadRemoteState, persistV2 } = await import("./vault-v2")
const { newNote } = await import("./models")
const {
  clearRollbackWatermark, getLastSeenGeneration, getRollbackWatermark
} = await import("./rollback-guard")

const password = "длинный-тестовый-пароль"

beforeEach(() => {
  cloud.store.clear()
  cloud.head = null
})

describe("сверка generation/vaultId (1.0.15)", () => {
  it("generation манифеста ниже головы: понятный отказ, watermark не записан", async () => {
    const { session } = await createVault(password)
    await persistV2(session, { ...session.vault, notes: [newNote("x")] })
    clearRollbackWatermark(session.vault.id)

    // Частичное восстановление: голова из более новой копии.
    cloud.head = { manifestId: cloud.head!.manifestId, generation: 99 }
    await expect(loadRemoteState(session.key, session.vault.id))
      .rejects.toThrow(/Поколение манифеста \(1\) не совпадает.*\(99\)/)
    // Прыгнувшее поколение guard не отравило.
    expect(getLastSeenGeneration(session.vault.id)).toBe(0)

    cloud.head = { manifestId: cloud.head.manifestId, generation: 1 }
    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.notes).toHaveLength(1)
    // После успешной загрузки watermark стоит вместе с manifestId.
    expect(getRollbackWatermark(session.vault.id)).toEqual({
      generation: 1,
      manifestId: cloud.head.manifestId
    })
  })

  it("generation манифеста выше головы: понятный отказ вместо вечного 409", async () => {
    const { session } = await createVault(password)
    const saved = await persistV2(
      session, { ...session.vault, notes: [newNote("x")] })
    await persistV2(saved, {
      ...saved.vault,
      notes: [{ ...saved.vault.notes[0], body: "y", updated: Date.now() + 1 }]
    })
    clearRollbackWatermark(session.vault.id)
    cloud.head = { manifestId: cloud.head!.manifestId, generation: 1 }
    await expect(loadRemoteState(session.key, session.vault.id))
      .rejects.toThrow(/Поколение манифеста \(2\) не совпадает.*\(1\)/)
    expect(getLastSeenGeneration(session.vault.id)).toBe(0)
  })

  it("vaultId манифеста не совпадает с заголовком: отказ, watermark не записан", async () => {
    const { session } = await createVault(password)
    await persistV2(session, { ...session.vault, notes: [newNote("x")] })
    clearRollbackWatermark(session.vault.id)

    await expect(loadRemoteState(session.key, crypto.randomUUID()))
      .rejects.toThrow(/принадлежит другому хранилищу/)
    expect(getLastSeenGeneration(session.vault.id)).toBe(0)

    const loaded = await loadRemoteState(session.key, session.vault.id)
    expect(loaded.vault.id).toBe(session.vault.id)
    expect(getRollbackWatermark(session.vault.id)).toEqual({
      generation: 1,
      manifestId: cloud.head!.manifestId
    })
  })

  it("старый формат watermark (голое число) читается, новый пишется с manifestId", async () => {
    const { recordWatermark } = await import("./rollback-guard")
    const vaultId = crypto.randomUUID()
    const data = new Map<string, string>([
      ["muninn.maxGen." + vaultId, "7"]
    ])
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k)
    })
    try {
      expect(getRollbackWatermark(vaultId))
        .toEqual({ generation: 7, manifestId: null })
      recordWatermark(vaultId, 7, "manifest-7")
      expect(getRollbackWatermark(vaultId))
        .toEqual({ generation: 7, manifestId: "manifest-7" })
      // Понижение generation не записывается никогда.
      recordWatermark(vaultId, 3, "manifest-3")
      expect(getRollbackWatermark(vaultId))
        .toEqual({ generation: 7, manifestId: "manifest-7" })
    } finally {
      vi.unstubAllGlobals()
      clearRollbackWatermark(vaultId)
    }
  })
})
