import { beforeEach, describe, expect, it } from "vitest"
import worker from "./index.js"

if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value: (a, b) => {
      const l = new Uint8Array(a), r = new Uint8Array(b)
      return l.length === r.length && l.every((v, i) => v === r[i])
    }
  })
}

const TOKEN = "k".repeat(48)
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const ids = count => Array.from({ length: count }, (_, n) => id(n + 1))

let registry, blobs, kv, kvReads, kvDown

function makeEnv(extra = {}) {
  return {
    MUNINN_ACCESS_TOKEN: TOKEN,
    VAULT: {
      async get(key) {
        kvReads++
        if (kvDown) throw new Error("KV down")
        return kv.get(key) ?? null
      },
      async put(key, bytes) { kv.set(key, bytes.slice().buffer) },
      async delete(key) { kv.delete(key) }
    },
    DB: {
      prepare(sql) {
        const exec = args => ({
          async first() {
            if (sql.includes("FROM cloud_objects WHERE object_id = ?"))
              return registry.get(args[0]) ?? null
            if (sql.includes("FROM blobs WHERE key = ?"))
              return blobs.has(args[0])
                ? { present: 1, data: blobs.get(args[0]) } : null
            return null
          },
          async all() {
            if (sql.includes("FROM cloud_objects WHERE object_id IN"))
              return { results: args.filter(a => registry.has(a))
                .map(a => ({ object_id: a, kind: registry.get(a).kind,
                  created_at: registry.get(a).created_at })) }
            if (sql.includes("FROM blobs WHERE key IN"))
              return { results: args.filter(a => blobs.has(a))
                .map(key => ({ key })) }
            return { results: [] }
          },
          async run() {
            // 1.0.15: claim/confirm/rollback реестра — честно, как D1.
            if (sql.includes("INSERT INTO cloud_objects")) {
              const [object_id, kind, encrypted_size, content_sha256, created_at] = args
              if (sql.includes("DO NOTHING") && registry.has(object_id))
                return { meta: { changes: 0 } }
              registry.set(object_id, {
                object_id, kind, encrypted_size, content_sha256, created_at })
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET encrypted_size")) {
              const [encrypted_size, content_sha256, created_at,
                object_id, oldSha, oldCreated] = args
              const row = registry.get(object_id)
              if (!row || row.content_sha256 !== oldSha ||
                  row.created_at !== oldCreated)
                return { meta: { changes: 0 } }
              Object.assign(row, { encrypted_size, content_sha256, created_at })
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET created_at = ? WHERE object_id = ? AND content_sha256")) {
              const [created_at, object_id, sha, lease] = args
              const row = registry.get(object_id)
              if (!row || row.content_sha256 !== sha ||
                  row.created_at !== lease)
                return { meta: { changes: 0 } }
              row.created_at = created_at
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET created_at")) {
              const [created_at, object_id, before] = args
              const row = registry.get(object_id)
              if (!row || !(row.created_at < before))
                return { meta: { changes: 0 } }
              row.created_at = created_at
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("DELETE FROM cloud_objects")) {
              const [object_id, sha, lease] = args
              const row = registry.get(object_id)
              if (!row || row.content_sha256 !== sha ||
                  row.created_at !== lease)
                return { meta: { changes: 0 } }
              registry.delete(object_id)
              return { meta: { changes: 1 } }
            }
            if (sql.includes("INSERT OR REPLACE INTO blobs"))
              blobs.set(args[0], args[1])
            return { meta: { changes: 1 } }
          }
        })
        return { bind: (...args) => exec(args), ...exec([]) }
      }
    },
    ...extra
  }
}

const call = (env, path, init) => worker.fetch(new Request(
  "https://muninn.test/api/v1/objects/" + path, {
    ...init,
    headers: { Authorization: "Bearer " + TOKEN, ...init.headers }
  }), env)

const put = (env, objectId, kind = "note") => call(env, objectId, {
  method: "PUT",
  headers: { "X-Muninn-Kind": kind, "X-Muninn-Dedup": "1" },
  body: new Uint8Array([1, 2, 3])
})

const exists = async (env, list) => (await call(env, "exists", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ ids: list })
})).json()

beforeEach(() => {
  registry = new Map()
  blobs = new Map()
  kv = new Map()
  kvReads = 0
  kvDown = false
})

describe("/objects/exists проверяет хранилище, а не только реестр", () => {
  it.each([["KV", {}], ["D1", { NOTES_DB: "d1" }]])(
    "%s: пропавший объект из пачки в 5 заметок перезаливается",
    async (_, extra) => {
      const env = makeEnv(extra)
      const list = ids(5)
      for (const one of list) await put(env, one)
      const storage = extra.NOTES_DB ? blobs : kv
      storage.delete("objects/" + list[2])

      const res = await exists(env, list)
      expect(res.present.sort()).toEqual(list.filter(one => one !== list[2]))
      expect(res.remaining).toEqual([])
      expect(registry.has(list[2])).toBe(true)

      registry.get(list[2]).created_at = 1
      expect((await put(env, list[2])).status).toBe(201)
      expect(storage.size).toBe(5)
      // Перезаписанное снова свежее: GC не заберёт его до публикации.
      expect(registry.get(list[2]).created_at).toBeGreaterThan(1)
      expect((await exists(env, list)).present).toHaveLength(5)
    })

  it("объекты в D1 не тратят обращений к KV", async () => {
    const env = makeEnv({ NOTES_DB: "d1" })
    const list = ids(100)
    for (const one of list) await put(env, one)
    kvReads = 0
    expect((await exists(env, list)).present).toHaveLength(100)
    expect(kvReads).toBe(0)
  })

  it("за вызов не больше 20 обращений, остаток уходит в remaining", async () => {
    const env = makeEnv()
    const list = ids(50)
    for (const one of list) await put(env, one, "attachment")
    let pending = list, calls = 0
    const present = []
    while (pending.length) {
      kvReads = 0
      const res = await exists(env, pending)
      expect(kvReads).toBeLessThanOrEqual(20)
      present.push(...res.present)
      pending = res.remaining
      calls++
    }
    expect(calls).toBe(3)
    expect(present.sort()).toEqual(list)
  })

  it("хранилище не отвечает: не подтверждаем и не зацикливаемся", async () => {
    const env = makeEnv()
    const list = ids(30)
    for (const one of list) await put(env, one)
    kvDown = true
    const res = await exists(env, list)
    expect(res).toEqual({ present: [], remaining: [] })
    expect(registry.size).toBe(30)
  })
})
