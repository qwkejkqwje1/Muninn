// persistV2 untouched fast path и переиспользование заметок в
// loadRemoteState: настоящий клиент, воркер и SQLite, как в
// reconcile.test.ts.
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
import { newNote, type Note } from "./models"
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

const byId = (notes: Note[], id: string) =>
  notes.find(n => n.id === id)!

describe("persistV2 untouched fast path", () => {
  it("неизменённая заметка без вложений переиспользуется объектом", async () => {
    const created = (await createV2("пароль-для-теста")).session
    const a = newNote("первая")
    const b = newNote("вторая")
    const first = await persistV2(created, {
      ...created.vault, notes: [a, b]
    })
    const savedA = byId(first.vault.notes, a.id)
    const savedB = byId(first.vault.notes, b.id)

    const editedA = { ...savedA, body: "первая, правка", updated: savedA.updated + 1 }
    const second = await persistV2(first, {
      ...first.vault, notes: [editedA, savedB]
    })
    // Untouched B — тот же объект, без zod parse и клона.
    expect(byId(second.vault.notes, b.id)).toBe(savedB)
    // Изменённая A прошла parse: возвращён клон с новым телом,
    // входной объект не мутирован.
    const savedEditedA = byId(second.vault.notes, a.id)
    expect(savedEditedA).not.toBe(editedA)
    expect(savedEditedA.body).toBe("первая, правка")
    expect(editedA.body).toBe("первая, правка")

    // Повторное сохранение без правок переиспользует обе.
    const third = await persistV2(second, second.vault)
    expect(byId(third.vault.notes, a.id)).toBe(savedEditedA)
    expect(byId(third.vault.notes, b.id)).toBe(savedB)
  })

  it("loadRemoteState переиспользует заметки с тем же objectId", async () => {
    const created = (await createV2("пароль-для-теста")).session
    const a = newNote("первая")
    const b = newNote("вторая")
    const first = await persistV2(created, {
      ...created.vault, notes: [a, b]
    })

    const load1 = await loadRemoteState(first.key)
    const load2 = await loadRemoteState(first.key)
    expect(byId(load2.vault.notes, a.id)).toBe(byId(load1.vault.notes, a.id))
    expect(byId(load2.vault.notes, b.id)).toBe(byId(load1.vault.notes, b.id))

    // Чужая правка B: A остаётся тем же объектом, B — новый.
    const savedB = byId(first.vault.notes, b.id)
    await persistV2(first, {
      ...first.vault,
      notes: first.vault.notes.map(n =>
        n.id === b.id
          ? { ...savedB, body: "вторая, чужая правка", updated: savedB.updated + 1 }
          : n)
    })
    const load3 = await loadRemoteState(first.key)
    expect(byId(load3.vault.notes, a.id)).toBe(byId(load1.vault.notes, a.id))
    expect(byId(load3.vault.notes, b.id)).not.toBe(byId(load1.vault.notes, b.id))
    expect(byId(load3.vault.notes, b.id).body).toBe("вторая, чужая правка")
  })
})
