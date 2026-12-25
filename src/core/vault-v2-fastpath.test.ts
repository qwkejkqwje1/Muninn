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

describe("persistV2: заметки с вложениями", () => {
  const png = btoa("picture-1")
  const withImage = () => {
    const note = newNote("с картинкой")
    note.images = [{
      id: crypto.randomUUID(), name: "a.png", type: "image/png", data: png
    }]
    return note
  }
  const saved = async () => {
    const created = (await createV2("пароль-для-теста")).session
    const first = await persistV2(created, {
      ...created.vault, notes: [withImage()]
    })
    const remote = await loadRemoteState(first.key)
    return { ...first, vault: remote.vault, v2: remote.state }
  }

  it("неизменённая переиспользуется объектом и не теряет ссылку", async () => {
    const session = await saved()
    const note = session.vault.notes[0]
    const next = await persistV2(session, {
      ...session.vault, notes: [note, newNote("новая")]
    })
    expect(byId(next.vault.notes, note.id)).toBe(note)
    expect(next.v2!.attachments).toEqual(session.v2!.attachments)
    const again = await loadRemoteState(next.key)
    expect(byId(again.vault.notes, note.id).images[0].objectId)
      .toBe(note.images[0].objectId)
  })

  it("новые байты при прежнем хэше заметки всё равно загружаются", async () => {
    const session = await saved()
    const note = session.vault.notes[0]
    const before = session.v2!.attachments[note.images[0].id]
    // Ссылки и payload прежние, изменились только сами байты.
    const redrawn = {
      ...note,
      images: [{ ...note.images[0], data: btoa("picture-2") }]
    }
    const next = await persistV2(session, {
      ...session.vault, notes: [redrawn]
    })
    expect(next.v2!.attachments[note.images[0].id]).not.toBe(before)
  })

  it("ссылка без хэша (старый манифест) не клонирует заметку", async () => {
    const session = await saved()
    const image = session.vault.notes[0].images[0]
    const note = {
      ...session.vault.notes[0],
      images: [{ ...image, hash: undefined }]
    }
    const v2 = {
      ...session.v2!,
      attachments: { [image.id]: image.objectId + ":unknown" }
    }
    // Первое сохранение фиксирует payload без хэша, второе — проверяемое.
    const first = await persistV2({ ...session, v2 }, { ...session.vault, notes: [note] })
    const stable = first.vault.notes[0]
    const second = await persistV2(first, { ...first.vault, notes: [stable, newNote("x")] })
    expect(byId(second.vault.notes, stable.id)).toBe(stable)
  })
})
