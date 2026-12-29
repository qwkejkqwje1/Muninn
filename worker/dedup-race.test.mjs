import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import worker from "./index.js"

// 1.0.15 (аудит P1-1): гонка dedup-PUT одного objectId с разным IV.
// Настоящий SQLite (node:sqlite) + все миграции, как в
// rekey/header-history тестах: семантика ON CONFLICT/UPDATE честная,
// а не имитация по подстрокам SQL.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const TOKEN = "t".repeat(48)
const ID = "11111111-1111-4111-8111-111111111111"

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function sha256Hex(bytes) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes))
  return [...hash].map(b => b.toString(16).padStart(2, "0")).join("")
}

function harness(extraEnv = {}) {
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort())
    sql.exec(readFileSync("migrations/" + f, "utf8"))
  const DB = { prepare(q) {
    let args = []
    const s = {
      bind: (...a) => (args = a, s),
      first: async () => sql.prepare(q).get(...args) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({
        meta: { changes: Number(sql.prepare(q).run(...args).changes) }
      })
    }
    return s
  } }
  const kv = new Map()
  const state = { putDelayMs: 0, putFails: false }
  const VAULT = {
    put: async (k, v) => {
      if (state.putDelayMs) await sleep(state.putDelayMs)
      if (state.putFails) throw new Error("KV put failed")
      kv.set(k, new Uint8Array(v).slice())
    },
    get: async k => kv.has(k) ? kv.get(k).slice().buffer : null,
    delete: async k => void kv.delete(k)
  }
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: TOKEN, ...extraEnv }
  const call = (path, init = {}) => worker.fetch(new Request(
    "https://x.test" + path,
    { ...init, headers: { Authorization: "Bearer " + TOKEN, ...init.headers } }
  ), env, {})
  const put = (body, { dedup = true, id = ID, kind = "note" } = {}) =>
    call("/api/v1/objects/" + id, {
      method: "PUT", body,
      headers: {
        "X-Muninn-Kind": kind,
        ...(dedup ? { "X-Muninn-Dedup": "1" } : {})
      }
    })
  const get = async (id = ID) => {
    const res = await call("/api/v1/objects/" + id)
    return {
      status: res.status,
      bytes: res.status === 200
        ? new Uint8Array(await res.arrayBuffer()) : null,
      body: res.status === 200 ? null : await res.json().catch(() => null)
    }
  }
  const row = (id = ID) => sql.prepare(
    "SELECT * FROM cloud_objects WHERE object_id = ?").get(id) ?? null
  return { sql, kv, state, env, call, put, get, row }
}

describe("1.0.15: гонка dedup-PUT не расходится реестр/blob", () => {
  it("параллельные dedup-PUT с задержкой blob-put: один 201, второй 200, GET = sha реестра", async () => {
    const h = harness()
    h.state.putDelayMs = 300
    const a = new Uint8Array([1, 1, 1, 1])
    const b = new Uint8Array([2, 2, 2, 2])
    const [ra, rb] = await Promise.all([h.put(a), h.put(b)])
    expect([ra.status, rb.status].sort()).toEqual([200, 201])
    const bodies = [await ra.clone().json(), await rb.clone().json()]
    expect(bodies.filter(x => x.deduplicated)).toHaveLength(1)

    const got = await h.get()
    expect(got.status).toBe(200)
    expect(await sha256Hex(got.bytes)).toBe(h.row().content_sha256)
  })

  it("сценарий аудита: медленное зеркало одного PUT не ломает объект навсегда", async () => {
    // A: primary пишется сразу, зеркало отвечает отказом с задержкой.
    // B (другое устройство, тот же plaintext, другой IV) успевает
    // целиком. На 1.0.14 A финиширует последним и unconditional
    // upsert ставит в реестр sha A при blob B везде: GET —
    // INTEGRITY_ERROR, dedup-повтор подтверждает битое.
    const mirror = new Map()
    const h = harness({
      BLOB_MIRROR: "webdav",
      WEBDAV_URL: "https://dav.test/root",
      WEBDAV_USER: "u", WEBDAV_PASSWORD: "p"
    })
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const key = decodeURIComponent(new URL(url).pathname)
      if (init.method === "PUT") {
        const bytes = new Uint8Array(init.body)
        if (bytes[0] === 1) {
          await sleep(600)
          return new Response(null, { status: 403 })
        }
        mirror.set(key, bytes.slice())
        return new Response(null, { status: 201 })
      }
      if (init.method === "GET" || init.method === "HEAD") {
        const bytes = mirror.get(key)
        if (!bytes) return new Response(null, { status: 404 })
        return new Response(
          init.method === "GET" ? bytes.slice() : null, { status: 200 })
      }
      if (init.method === "DELETE") {
        mirror.delete(key)
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 201 })
    })
    try {
      const a = new Uint8Array([1, 1, 1, 1])
      const b = new Uint8Array([2, 2, 2, 2])
      const pa = h.put(a)
      await sleep(100)
      const rb = await h.put(b)
      const ra = await pa
      expect([ra.status, rb.status].sort()).toEqual([200, 201])

      const got = await h.get()
      expect(got.status).toBe(200)
      expect(await sha256Hex(got.bytes)).toBe(h.row().content_sha256)

      // Dedup-повтор третьим IV подтверждает исправное, а не битое.
      const retry = await h.put(new Uint8Array([3, 3, 3, 3]))
      expect(retry.status).toBe(200)
      expect((await retry.json()).deduplicated).toBe(true)
      const after = await h.get()
      expect(after.status).toBe(200)
      expect(await sha256Hex(after.bytes)).toBe(h.row().content_sha256)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("dedup-повтор чинит blob с чужими байтами того же размера", async () => {
    const h = harness()
    expect((await h.put(new Uint8Array([1, 1, 1, 1]))).status).toBe(201)
    // Расхождение реестра и blob, как после гонки 1.0.14.
    h.kv.set("objects/" + ID, new Uint8Array([9, 9, 9, 9]))
    expect((await h.get()).status).toBe(503)

    const repair = await h.put(new Uint8Array([3, 3, 3, 3]))
    expect(repair.status).toBe(201)
    const got = await h.get()
    expect(got.status).toBe(200)
    expect([...got.bytes]).toEqual([3, 3, 3, 3])
    expect(await sha256Hex(got.bytes)).toBe(h.row().content_sha256)
  })

  it("не-dedup PUT с совпавшим sha и отсутствующим blob записывает объект", async () => {
    const h = harness()
    const bytes = new Uint8Array([7, 7, 7])
    expect((await h.put(bytes, { dedup: false })).status).toBe(201)
    h.kv.delete("objects/" + ID)
    expect((await h.get()).status).toBe(503)

    const again = await h.put(bytes, { dedup: false })
    expect(again.status).toBe(201)
    const got = await h.get()
    expect(got.status).toBe(200)
    expect([...got.bytes]).toEqual([7, 7, 7])
  })

  it("claim в полёте не публикуется и не считается существующим", async () => {
    const h = harness()
    const manifest = crypto.randomUUID()
    // Строка-claim: blob уже лёг, подтверждение ещё не пришло.
    h.kv.set("objects/" + manifest, new Uint8Array([5, 5, 5]))
    h.sql.prepare(
      "INSERT INTO cloud_objects (object_id, kind, encrypted_size, content_sha256, created_at) VALUES (?, 'manifest', 3, ?, ?)")
      .run(manifest, await sha256Hex(new Uint8Array([5, 5, 5])),
        Date.now() + 60_000)
    const publish = await h.call("/api/v1/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expectedManifestId: null, manifestId: manifest, generation: 1
      })
    })
    expect(publish.status).toBe(400)
    expect((await publish.json()).code).toBe("MANIFEST_MISSING")

    const exists = await h.call("/api/v1/objects/exists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [manifest] })
    })
    expect((await exists.json()).present).toEqual([])
  })

  it("сбой записи blob не оставляет строку реестра; повтор проходит", async () => {
    const h = harness()
    h.state.putFails = true
    expect((await h.put(new Uint8Array([1, 2, 3]))).status).toBe(503)
    expect(h.row()).toBeNull()

    h.state.putFails = false
    expect((await h.put(new Uint8Array([1, 2, 3]))).status).toBe(201)
    expect((await h.get()).status).toBe(200)
  })

  it("сбой ремонтной записи возвращает прежнюю строку реестра", async () => {
    const h = harness()
    const a = new Uint8Array([1, 1, 1, 1])
    expect((await h.put(a)).status).toBe(201)
    const before = h.row()
    h.kv.delete("objects/" + ID)

    h.state.putFails = true
    expect((await h.put(new Uint8Array([3, 3, 3, 3]))).status).toBe(503)
    expect(h.row().content_sha256).toBe(before.content_sha256)
    expect(h.row().created_at).toBe(before.created_at)

    h.state.putFails = false
    expect((await h.put(new Uint8Array([3, 3, 3, 3]))).status).toBe(201)
    expect([...(await h.get()).bytes]).toEqual([3, 3, 3, 3])
  })
})
