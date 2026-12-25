// Удаление навсегда на двух устройствах: настоящий клиент, воркер
// и SQLite. Хэши здесь те, что получаются в жизни, а не подставные.
// @ts-ignore
import { readdirSync, readFileSync } from "node:fs"
// @ts-ignore
import { createRequire } from "node:module"
// @ts-ignore
import { timingSafeEqual } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
// @ts-ignore
import worker from "../../worker/index.js"
import { connectCloud } from "./cloud-client"
import type { Session } from "./crypto"
import { newNote, type Note } from "./models"
import { reconcile } from "./reconcile"
import { savePendingDelta, restorePending, type PendingStore } from "./queue"
import { createV2, loadRemoteState, persistV2 } from "./vault-v2"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
const kv = new Map<string, Uint8Array>()

beforeEach(async () => {
  ;(crypto.subtle as any).timingSafeEqual ??= timingSafeEqual
  kv.clear()
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort())
    sql.exec(readFileSync("migrations/" + f, "utf8"))
  const DB = { prepare(q: string) {
    let args: unknown[] = []
    const s = {
      bind: (...a: unknown[]) => (args = a, s),
      first: async () => sql.prepare(q).get(...args) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...args).changes) } })
    }
    return s
  } }
  const env = {
    DB, MUNINN_ACCESS_TOKEN: "t".repeat(48),
    VAULT: {
      put: async (k: string, v: Uint8Array) => void kv.set(k, new Uint8Array(v)),
      get: async (k: string) => kv.get(k)?.slice().buffer ?? null,
      delete: async (k: string) => void kv.delete(k)
    }
  }
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    worker.fetch(new Request("https://x" + path, init), env, {}))
  await connectCloud(env.MUNINN_ACCESS_TOKEN)
})

const bytes = (text: string) => btoa(text)
function rich() {
  const note = newNote("с картинкой и файлом\r\n- [ ] задача  ")
  note.images = [{
    id: crypto.randomUUID(), name: "a.png", type: "image/png", data: bytes("png")
  }]
  note.files = [{
    id: crypto.randomUUID(), name: "a.pdf", type: "application/pdf",
    size: 3, data: bytes("pdf")
  }]
  return note
}

// Оба устройства открыли хранилище из облака, как после перезапуска.
async function devices() {
  const created = (await createV2("пароль-для-теста")).session
  const notes = [rich(), { ...newNote("в корзине"), deleted: true }, newNote("живая")]
  const first = await persistV2(created, { ...created.vault, notes })
  const open = async (): Promise<Session> => {
    const remote = await loadRemoteState(first.key)
    return { ...first, vault: remote.vault, v2: remote.state }
  }
  return { a: await open(), b: await open(), ids: notes.map(n => n.id) }
}

const without = (s: Session, ids: string[]) =>
  ({ ...s.vault, notes: s.vault.notes.filter(n => !ids.includes(n.id)) })
const bodies = (notes: Note[]) => notes.map(n => n.body).sort()

async function sync(s: Session, local = s.vault) {
  const remote = await loadRemoteState(s.key)
  const result = await reconcile(s.key, s.v2, local.notes, remote)
  expect(result.conflicts).toEqual([])
  await persistV2({ ...s, v2: remote.state }, { ...local, notes: result.merged })
  return (await loadRemoteState(s.key)).vault.notes
}

describe("удаление навсегда между устройствами", () => {
  it("другое устройство с правкой соседней заметки не возвращает удалённые", async () => {
    const { a, b, ids } = await devices()
    await persistV2(a, without(a, ids.slice(0, 2)))
    const local = {
      ...b.vault,
      notes: b.vault.notes.map(n => n.id === ids[2]
        ? { ...n, body: "живая, правка", updated: n.updated + 1 } : n)
    }
    expect(bodies(await sync(b, local))).toEqual(["живая, правка"])
  })

  it("удаливший не получает заметки обратно после чужой публикации", async () => {
    const { a, b, ids } = await devices()
    await persistV2(b, {
      ...b.vault, notes: [newNote("новая с B"), ...b.vault.notes]
    })
    expect(bodies(await sync(a, without(a, ids.slice(0, 2)))))
      .toEqual(["живая", "новая с B"])
  })

  it("после офлайн-очереди (перезапуск) удаление не теряется", async () => {
    const { a, b, ids } = await devices()
    const data = new Map<string, Uint8Array>()
    const store: PendingStore = {
      get: async id => data.get(id),
      put: async (id, value) => void data.set(id, value),
      delete: async id => void data.delete(id),
      keys: async () => [...data.keys()]
    }
    await savePendingDelta(a.key, {
      vault: without(a, ids.slice(0, 2)), base: a.v2!, changed: 2, savedAt: 1
    }, store)
    await persistV2(b, { ...b.vault, notes: [newNote("новая с B"), ...b.vault.notes] })
    const remote = await loadRemoteState(a.key)
    const restored = (await restorePending(a.key, a.vault.id,
      { vault: remote.vault, v2: remote.state }, store))!
    expect(bodies(await sync({ ...a, v2: restored.base }, restored.vault)))
      .toEqual(["живая", "новая с B"])
  })
})
