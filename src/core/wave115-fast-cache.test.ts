import "fake-indexeddb/auto"
import { beforeEach, describe, expect, it, vi } from "vitest"

// Волна 1.0.15, п.7: fast-cache монотонный guard и сериализация.
// Шифрование замокано тождественным с инвертированной задержкой:
// чем меньше generation, тем дольше «шифруется» снимок — без
// сериализации устаревший лёг бы поверх свежего.

vi.mock("./vault-v2", () => ({
  encryptObject: async (
    _key: CryptoKey, _vaultId: string, _kind: string, plain: Uint8Array
  ) => {
    const parsed = JSON.parse(new TextDecoder().decode(plain))
    const generation = parsed.v2.generation as number
    await new Promise(r => setTimeout(r, Math.max(0, 10 - generation) * 15))
    return plain
  },
  decryptObject: async (
    _key: CryptoKey, _vaultId: string, _kind: string, cipher: Uint8Array
  ) => cipher
}))

vi.mock("./object-cache", () => ({
  cachedObjectIds: async () => new Set<string>()
}))

import {
  clearFastSnapshot, isStaleSnapshot, loadFastSnapshot,
  saveFastSnapshot, type FastSnapshot
} from "./fast-cache"

const VAULT_ID = "11111111-1111-4111-8111-111111111111"
const key = {} as CryptoKey

function snapshot(
  generation: number, savedAt: number, marker = ""
): FastSnapshot {
  return {
    header: { vaultId: VAULT_ID } as FastSnapshot["header"],
    vault: {
      schemaVersion: 1,
      id: VAULT_ID,
      folders: [],
      notes: marker
        ? [{
            id: "n1", title: marker, body: "", folder: "", tags: [],
            images: [], created: 1, updated: 1
          } as unknown as FastSnapshot["vault"]["notes"][number]]
        : []
    },
    v2: {
      manifestId: "m" + generation,
      generation,
      noteObjects: {},
      attachments: {}
    },
    savedAt
  }
}

describe("1.0.15 п.7: fast-cache guard", () => {
  beforeEach(async () => {
    await clearFastSnapshot()
  })

  it("две записи с инвертированными задержками: финальный — больший generation", async () => {
    const stale = saveFastSnapshot(key, snapshot(5, 1000))
    const fresh = saveFastSnapshot(key, snapshot(6, 2000))
    await Promise.all([stale, fresh])
    const loaded = await loadFastSnapshot(key, VAULT_ID)
    expect(loaded?.v2.generation).toBe(6)
  })

  it("устаревший снимок, пришедший позже, поверх свежего не ложится", async () => {
    await saveFastSnapshot(key, snapshot(6, 2000))
    await saveFastSnapshot(key, snapshot(5, 3000))
    const loaded = await loadFastSnapshot(key, VAULT_ID)
    expect(loaded?.v2.generation).toBe(6)
    expect(loaded?.savedAt).toBe(2000)
  })

  it("та же generation: решает savedAt (смена заголовка не откатывается)", async () => {
    await saveFastSnapshot(key, snapshot(6, 2000, "новый заголовок"))
    await saveFastSnapshot(key, snapshot(6, 1000, "старый заголовок"))
    let loaded = await loadFastSnapshot(key, VAULT_ID)
    expect(loaded?.vault.notes[0]?.title).toBe("новый заголовок")

    await saveFastSnapshot(key, snapshot(6, 3000, "ещё новее"))
    loaded = await loadFastSnapshot(key, VAULT_ID)
    expect(loaded?.vault.notes[0]?.title).toBe("ещё новее")
  })

  it("clear в той же цепочке: поставленная запись не воскрешает снимок", async () => {
    const saving = saveFastSnapshot(key, snapshot(6, 2000))
    const clearing = clearFastSnapshot()
    await Promise.all([saving, clearing])
    expect(await loadFastSnapshot(key, VAULT_ID)).toBeNull()
  })

  it("isStaleSnapshot: другое хранилище не считается устаревшим", () => {
    const existing = { vaultId: VAULT_ID, generation: 6, savedAt: 2000 }
    expect(isStaleSnapshot(
      { vaultId: "other", generation: 1, savedAt: 1 }, existing)).toBe(false)
    expect(isStaleSnapshot(
      { vaultId: VAULT_ID, generation: 6, savedAt: 2000 }, existing)).toBe(false)
    expect(isStaleSnapshot(
      { vaultId: VAULT_ID, generation: 7, savedAt: 1 }, existing)).toBe(false)
    expect(isStaleSnapshot(
      { vaultId: VAULT_ID, generation: 5, savedAt: 9999 }, existing)).toBe(true)
  })
})
