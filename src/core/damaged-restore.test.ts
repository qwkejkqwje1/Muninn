import { describe, expect, it, vi } from "vitest"

const store = new Map<string, Uint8Array>()
let head: string | null = null
let headGeneration = 1
vi.mock("./cloud-client", async original => ({
  ...(await original<typeof import("./cloud-client")>()),
  getHead2: async () => ({ exists: !!head, manifestId: head, generation: headGeneration, savedAt: 0 }),
  putObject: async (id: string, _k: string, b: Uint8Array) => void store.set(id, b),
  getObject: async (id: string) => {
    const b = store.get(id)
    if (b) return b
    const { CloudError } = await original<typeof import("./cloud-client")>()
    throw new CloudError("нет", "NOT_FOUND", 404)
  },
  checkObjectsExist: async () => new Set<string>(),
  publishHead: async (_e: unknown, id: string, generation: number) =>
    void (head = id, headGeneration = generation)
}))

const { createVault } = await import("./crypto")
const { persistV2, loadRemoteState } = await import("./vault-v2")
const { buildChunkedZipBytes, restoreChunkedZip } = await import("./portable")
const { newNote } = await import("./models")

const password = "длинный-тестовый-пароль"

describe("повреждённая заметка и копия", () => {
  it("открывает остальное и не выбрасывает ссылку при сохранении", async () => {
    const { session } = await createVault(password)
    const vault = { ...session.vault, notes: [newNote("целая"), newNote("битая")] }
    const saved = await persistV2(session, vault)
    const lost = saved.v2!.noteObjects[vault.notes[1].id].objectId
    store.delete(lost)
    const opened = await loadRemoteState(session.key)
    expect(opened.vault.notes).toHaveLength(1)
    await persistV2({ ...saved, vault: opened.vault, v2: opened.state }, opened.vault)
    const again = await loadRemoteState(session.key)
    expect(again.state.damaged?.[0].entry.objectId).toBe(lost)
  }, 20000)

  it("восстанавливает копию больше 16 МиБ, названия папок зашифрованы", async () => {
    const { session } = await createVault(password)
    const vault = {
      ...session.vault,
      folders: [{ path: "СекретнаяПапка", order: 0 }],
      notes: Array.from({ length: 180 }, (_, i) => newNote(i + " " + "x".repeat(99000)))
    }
    const zip = await buildChunkedZipBytes(session, vault)
    expect(zip.byteLength).toBeGreaterThan(16 * 1024 * 1024)
    expect(new TextDecoder().decode(zip)).not.toContain("СекретнаяПапка")
    const restored = await restoreChunkedZip(zip, password)
    expect(restored.vault.notes).toHaveLength(180)
    expect(restored.vault.folders[0].path).toBe("СекретнаяПапка")
  }, 30000)
})
