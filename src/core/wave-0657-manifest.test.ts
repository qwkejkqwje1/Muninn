import "fake-indexeddb/auto"
import { describe, expect, it, vi } from "vitest"
import { countDamagedVersions } from "./history"
import {
  checkManifest, chunkedRootSchema, manifestPartSchema, manifestSchema
} from "./manifest-schema"
import {
  assertNoRollback, hydrateRollbackWatermark, RollbackError
} from "./rollback-guard"

const good = {
  schemaVersion: 2, vaultId: "v", generation: 1,
  notes: [{ id: "a", objectId: "o", hash: "h" }], attachments: {}
}

describe("манифест (0.7)", () => {
  it("старый минимальный манифест проходит, лишние поля сохраняются", () => {
    const value = { ...good, будущее: 1 }
    expect(checkManifest(manifestSchema, value, "т")).toBe(value)
  })
  it.each([
    { notes: [{ id: "a", hash: "h" }] },
    { notes: [null] },
    { attachments: { a: 5 } },
    { generation: "1" }
  ])("битый манифест %j отклонён понятной ошибкой", patch => {
    expect(() => checkManifest(manifestSchema, { ...good, ...patch }, "т"))
      .toThrow(/Некорректный манифест/)
  })
  it("битые корень и часть отклонены", () => {
    expect(() => checkManifest(chunkedRootSchema,
      { ...good, schemaVersion: 3, chunks: [] }, "т")).toThrow()
    expect(() => checkManifest(manifestPartSchema, { notes: [] }, "т")).toThrow()
  })
  it("считает повреждённые версии истории", () => {
    const ok = { objectId: "o", hash: "h", at: 1, refs: [] }
    expect(countDamagedVersions(
      { a: [ok, null, { ...ok, refs: 1 }], чужая: [null] }, new Set(["a"]))).toBe(2)
  })
})

describe("rollback-guard (0.7)", () => {
  it("срабатывает при пустом localStorage по отметке из IndexedDB", async () => {
    const data = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k)
    })
    const id = crypto.randomUUID()
    assertNoRollback(id, 9)
    await new Promise(resolve => setTimeout(resolve, 50))
    data.clear()
    await hydrateRollbackWatermark(id)
    expect(() => assertNoRollback(id, 8)).toThrow(RollbackError)
    vi.unstubAllGlobals()
  })
})
