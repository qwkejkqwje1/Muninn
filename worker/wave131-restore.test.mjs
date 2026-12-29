import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "./index.js"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)
const MASTER = "m".repeat(48)
const U = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0")

function harness() {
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
  const VAULT = {
    put: async (k, v) => void kv.set(k, new Uint8Array(v).slice()),
    get: async k => kv.has(k) ? kv.get(k).slice().buffer : null,
    delete: async k => void kv.delete(k)
  }
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: MASTER, NOTES_DB: "d1" }
  const call = (path, init = {}) => worker.fetch(
    new Request("https://x.test" + path, {
      ...init,
      headers: {
        Authorization: "Bearer " + MASTER,
        "Content-Type": "application/json", ...init.headers
      }
    }), env, {})
  const json = (path, body) => call(path, {
    method: "POST", body: JSON.stringify(body)
  })
  return { sql, kv, env, call, json }
}

function seedManifest(h, id, publishedAt, generation) {
  h.sql.prepare(
    "INSERT INTO cloud_objects " +
    "(object_id, kind, encrypted_size, content_sha256, created_at, published_at) " +
    "VALUES (?, 'manifest', 100, 'x', ?, ?)"
  ).run(id, publishedAt, publishedAt)
  h.sql.prepare(
    "INSERT INTO restore_points (manifest_id, generation, published_at) " +
    "VALUES (?, ?, ?)"
  ).run(id, generation, publishedAt)
  h.kv.set("objects/" + id, new Uint8Array([1]))
}

describe("1.0.31: точки восстановления на сервере", () => {
  it("список точек: пять последних и дневные за 30 дней, по published_at", async () => {
    const h = harness()
    const now = Date.now()
    for (let i = 0; i < 8; i++)
      seedManifest(h, U(100 + i), now - i * 3600000, 100 - i)
    seedManifest(h, U(200), now - 86400000, 90)
    seedManifest(h, U(201), now - 86400000 - 3600000, 89)
    seedManifest(h, U(202), now - 29 * 86400000, 80)
    seedManifest(h, U(203), now - 31 * 86400000, 70)
    // created_at «освежили» проверкой наличия — точка не молодеет.
    h.sql.prepare("UPDATE cloud_objects SET created_at = ? WHERE object_id = ?")
      .run(now, U(203))
    h.sql.prepare(
      "INSERT INTO cloud_head (id, manifest_id, generation, saved_at) " +
      "VALUES (1, ?, 100, ?)"
    ).run(U(100), now)
    const res = await h.call("/api/v1/restore-points")
    expect(res.status).toBe(200)
    const { points } = await res.json()
    const ids = points.map(p => p.manifestId)
    expect(ids).toContain(U(100))
    expect(ids).toContain(U(104))
    expect(ids).not.toContain(U(105))
    expect(ids).toContain(U(200))
    expect(ids).not.toContain(U(201))
    expect(ids).toContain(U(202))
    expect(ids).not.toContain(U(203))
    expect(points.find(p => p.manifestId === U(100)).current).toBe(true)
    expect(points.find(p => p.manifestId === U(200)).generation).toBe(90)
  })

  it("cleanup не удаляет манифест точки, мусор удаляет", async () => {
    const h = harness()
    const now = Date.now()
    seedManifest(h, U(300), now - 3600000, 5)
    seedManifest(h, U(301), now - 86400000, 4)
    h.sql.prepare(
      "INSERT INTO cloud_objects " +
      "(object_id, kind, encrypted_size, content_sha256, created_at) " +
      "VALUES (?, 'note', 10, 'x', ?)"
    ).run(U(302), now - 86400000)
    h.kv.set("objects/" + U(302), new Uint8Array([2]))
    h.sql.prepare(
      "INSERT INTO cloud_head (id, manifest_id, generation, saved_at) " +
      "VALUES (1, ?, 5, ?)"
    ).run(U(300), now)
    const res = await h.json("/api/v1/cleanup",
      { deleteIds: [U(301), U(302)], generation: 5 })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.deleted).toBe(1)
    expect(h.kv.has("objects/" + U(301))).toBe(true)
    expect(h.kv.has("objects/" + U(302))).toBe(false)
    expect(h.sql.prepare(
      "SELECT COUNT(*) AS n FROM cloud_objects WHERE object_id = ?"
    ).get(U(301)).n).toBe(1)
  })

  it("публикация записывает точку и published_at", async () => {
    const h = harness()
    const now = Date.now()
    h.sql.prepare(
      "INSERT INTO cloud_objects " +
      "(object_id, kind, encrypted_size, content_sha256, created_at) " +
      "VALUES (?, 'manifest', 100, 'x', ?)"
    ).run(U(400), now - 86400000)
    const res = await h.json("/api/v1/publish", {
      expectedManifestId: null, manifestId: U(400), generation: 1
    })
    expect(res.status).toBe(200)
    const point = h.sql.prepare(
      "SELECT * FROM restore_points WHERE manifest_id = ?").get(U(400))
    expect(point.generation).toBe(1)
    expect(point.published_at).toBeGreaterThan(now - 60000)
    const obj = h.sql.prepare(
      "SELECT published_at FROM cloud_objects WHERE object_id = ?"
    ).get(U(400))
    expect(obj.published_at).toBe(point.published_at)
  })
})
