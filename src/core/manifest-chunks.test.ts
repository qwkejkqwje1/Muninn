import { expect, it, vi } from "vitest"

const store = new Map<string, Uint8Array>()
let puts: string[] = []
let gets: string[] = []
let head: string | null = null
let headGeneration = 1
vi.mock("./cloud-client", async original => ({
  ...(await original<typeof import("./cloud-client")>()),
  getHead2: async () => ({ exists: !!head, manifestId: head, generation: headGeneration, savedAt: 0 }),
  putObject: async (id: string, kind: string, b: Uint8Array) => { puts.push(kind); store.set(id, b) },
  getObject: async (id: string) => { gets.push(id); return store.get(id)! },
  checkObjectsExist: async () => new Set<string>(),
  publishHead: async (_e: unknown, id: string, generation: number) =>
    void (head = id, headGeneration = generation)
}))

const { createVault } = await import("./crypto")
const { persistV2, loadRemoteState } = await import("./vault-v2")
const { newNote } = await import("./models")
const { chunking } = await import("./manifest-chunks")

it("правка одной заметки отправляет одну часть и корень", async () => {
  chunking.minNotes = 40
  const { session } = await createVault("длинный-тестовый-пароль")
  const notes = Array.from({ length: 60 }, (_, i) => newNote("n" + i))
  const saved = await persistV2(session, { ...session.vault, notes })
  expect(saved.v2!.chunks).toHaveLength(16)
  puts = []
  const edited = notes.map((n, i) => i ? n : { ...n, body: "правка" })
  await persistV2(saved, { ...saved.vault, notes: edited })
  // Одна заметка, одна часть (обе "note") и корень.
  expect(puts.filter(k => k === "manifest")).toHaveLength(1)
  expect(puts.filter(k => k === "note")).toHaveLength(2)
  const loaded = await loadRemoteState(session.key)
  expect(loaded.vault.notes).toHaveLength(60)
  expect(loaded.vault.notes.find(n => n.id === notes[0].id)!.body).toBe("правка")
  expect(loaded.state.chunks).toHaveLength(16)
  gets = []
  await loadRemoteState(session.key)
  // Повторная загрузка читает только корень и части, не заметки.
  expect(gets).toHaveLength(17)
}, 30000)

it("split/join сохраняет все карты и корень v3 без заметок", async () => {
  const { splitManifest, joinManifest } = await import("./manifest-chunks")
  const manifest = {
    schemaVersion: 2, vaultId: "v", generation: 7,
    notes: [{ id: "a111", objectId: "o1" }, { id: "0111", objectId: "o2" }],
    attachments: { f222: "att:hash" }, thumbs: { f222: "th:hash" },
    history: { a111: [{ objectId: "old" }] },
    folders: [{ id: "fold", name: "Папка" }], inboxKey: { wrappedPrivate: "x" }
  }
  const { root, parts } = splitManifest(manifest)
  expect(root.schemaVersion).toBe(3)
  expect(root.notes).toBeUndefined()
  expect(parts).toHaveLength(16)
  const joined = joinManifest({ ...root, chunks: ["c"] }, parts)
  expect(joined.schemaVersion).toBe(2)
  expect(joined.chunks).toBeUndefined()
  expect(joined.notes).toHaveLength(2)
  expect(joined.attachments).toEqual(manifest.attachments)
  expect(joined.thumbs).toEqual(manifest.thumbs)
  expect(joined.history).toEqual(manifest.history)
  expect(joined.folders).toEqual(manifest.folders)
  expect(joined.inboxKey).toEqual(manifest.inboxKey)
})

it("повторное сохранение без правок не перезаливает корзины", async () => {
  chunking.minNotes = 40
  const { session } = await createVault("длинный-тестовый-пароль")
  const notes = Array.from({ length: 60 }, (_, i) => newNote("m" + i))
  const saved = await persistV2(session, { ...session.vault, notes })
  puts = []
  const again = await persistV2(saved, saved.vault)
  expect(puts.filter(k => k === "manifest")).toHaveLength(1)
  expect(puts.filter(k => k === "note")).toHaveLength(0)
  expect(again.v2!.chunks).toEqual(saved.v2!.chunks)
}, 30000)

it("сборка мусора не трогает живые корзины и удаляет осиротевшие", async () => {
  const { findOrphans } = await import("./orphans")
  const { session } = await createVault("длинный-тестовый-пароль")
  const state = {
    manifestId: "root", generation: 1, noteObjects: {}, attachments: {},
    chunks: ["chunk-live"]
  }
  const plan = findOrphans(state as never, session.vault, [
    { id: "root", kind: "manifest", size: 10, created: 0 },
    { id: "chunk-live", kind: "note", size: 10, created: 0 },
    { id: "chunk-stale", kind: "note", size: 10, created: 0 }
  ])
  expect(plan.deleteIds).toEqual(["chunk-stale"])
})
