// Отчёт GC: настоящий клиент, воркер и SQLite.
// Живые объекты (в том числе прикреплённые файлы и версии из истории)
// не должны попадать в кандидаты.
// @ts-ignore
import { readdirSync, readFileSync } from "node:fs"
// @ts-ignore
import { createRequire } from "node:module"
// @ts-ignore
import { timingSafeEqual } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
// @ts-ignore
import worker from "../../worker/index.js"
import { connectCloud, listObjects } from "./cloud-client"
import { findOrphans } from "./orphans"
import { buildGcReport } from "./gc-report"
import { newNote } from "./models"
import { createV2, persistV2 } from "./vault-v2"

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

describe("GC и прикреплённые файлы", () => {
  it("файл живой заметки не считается мусором", async () => {
    const created = (await createV2("пароль-для-теста")).session
    const note = newNote("с файлом")
    note.files = [{
      id: crypto.randomUUID(), name: "a.pdf", type: "application/pdf",
      size: 4, data: "AQIDBA=="
    }]
    const saved = await persistV2(created, {
      ...created.vault, notes: [note]
    })
    const objectId = saved.vault.notes[0].files![0].objectId!
    const { objects } = await listObjects()
    expect(objects.map(o => o.id)).toContain(objectId)
    expect(findOrphans(saved.v2!, saved.vault, objects).deleteIds)
      .not.toContain(objectId)
  })
})

describe("отчёт о мусоре", () => {
  it("причины сходятся с реестром, живые и свежие не кандидаты", () => {
    const now = 10_000_000
    const obj = (id: string, kind: string, size: number, created: number) =>
      ({ id, kind, size, created })
    const report = buildGcReport({
      manifestId: "m", generation: 1, attachments: {},
      noteObjects: { n: { objectId: "live", hash: "h", refs: ["att"] } },
      history: { n: [{ objectId: "old", hash: "o", at: 1, refs: [] }] }
    }, { notes: [] } as never, [
      obj("m", "manifest", 1, 500), obj("live", "note", 1, 500),
      obj("att", "attachment", 77, 500), obj("old", "note", 1, 100),
      obj("fresh", "note", 1, now - 1000), obj("m0", "manifest", 1, 100),
      obj("before", "note", 1, 100), obj("dup", "attachment", 77, 900),
      obj("gone", "note", 1, 900), obj("odd", "attachment", 5, 900)
    ], now)
    expect(Object.fromEntries(report.candidates.map(c => [c.id, c.reason])))
      .toEqual({
        m0: "manifest", before: "reupload", dup: "duplicate",
        gone: "note", odd: "other"
      })
    expect(report.live.count + report.history.count + report.fresh.count +
      report.candidates.length).toBe(report.total.count)
  })
})
