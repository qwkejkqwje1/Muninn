import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it, vi } from "vitest"
import worker from "./index.js"

// 1.0.15 (аудит H3, решение владельца): админ-операции и cleanup
// зеркала — только главный ключ. Full-токен доверенного устройства
// сохраняет синхронизацию, publish/rekey, inbox, link-preview,
// самообновление токена и удаление самого себя (выход с устройства).
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const MASTER = "m".repeat(48)
const DEVICE = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const PUBLIC_ID = "AbCdEfGhIjKlMnOpQrStUv"
const PAYLOAD = "A".repeat(64)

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
  const VAULT = {
    put: async (k, v) => void kv.set(k, new Uint8Array(v).slice()),
    get: async k => kv.has(k) ? kv.get(k).slice().buffer : null,
    delete: async k => void kv.delete(k)
  }
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: MASTER, ...extraEnv }
  const call = (path, init = {}, token = MASTER) => worker.fetch(
    new Request("https://x.test" + path, {
      ...init,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        ...init.headers
      }
    }), env, {})
  const json = (path, body, token, method = "POST") =>
    call(path, { method, body: JSON.stringify(body) }, token)
  async function deviceToken(id = DEVICE) {
    const res = await json("/api/v1/devices/trust",
      { id, name: "Телефон", scope: "full" })
    expect(res.status).toBe(200)
    return (await res.json()).token
  }
  return { sql, kv, env, call, json, deviceToken }
}

describe("1.0.15 H3: full-токену запрещены админ-операции", () => {
  it("внешний контур, виджет, чужие устройства и токены — 403 ADMIN_ONLY", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const expiresAt = Date.now() + 60_000
    const attempts = [
      () => h.json("/api/v1/public",
        { id: PUBLIC_ID, payload: PAYLOAD, expiresAt }, token),
      () => h.call("/api/v1/public/" + PUBLIC_ID,
        { method: "DELETE" }, token),
      () => h.json("/api/v1/ai/grants", {
        id: OTHER, tokenHash: "a".repeat(64), payload: PAYLOAD,
        noteCount: 1, expiresAt
      }, token),
      () => h.call("/api/v1/ai/grants/" + OTHER,
        { method: "DELETE" }, token),
      () => h.call("/api/v1/widget/token", { method: "POST" }, token),
      () => h.call("/api/v1/widget/token", { method: "DELETE" }, token),
      () => h.call("/api/v1/devices/" + OTHER,
        { method: "DELETE" }, token),
      () => h.json("/api/v1/devices/trust",
        { id: OTHER, name: "Второе", scope: "full" }, token),
      () => h.json("/api/v1/devices/trust",
        { id: OTHER, name: "Расширение", scope: "inbox" }, token),
      () => h.json("/api/v1/devices",
        { id: OTHER, name: "Чужое" }, token)
    ]
    for (const attempt of attempts) {
      const res = await attempt()
      expect(res.status).toBe(403)
      const body = await res.json()
      expect(body.code).toBe("ADMIN_ONLY")
      expect(body.message).toMatch(/главн/)
    }
    // Ничего из запрещённого не создалось.
    expect(h.sql.prepare(
      "SELECT COUNT(*) AS n FROM public_snapshots").get().n).toBe(0)
    expect(h.sql.prepare(
      "SELECT COUNT(*) AS n FROM ai_grants").get().n).toBe(0)
    expect(h.sql.prepare(
      "SELECT COUNT(*) AS n FROM widget_tokens").get().n).toBe(0)
    expect(h.sql.prepare(
      "SELECT COUNT(*) AS n FROM device_tokens WHERE device_id = ?")
      .get(OTHER).n).toBe(0)
  })

  it("главному ключу те же операции разрешены", async () => {
    const h = harness()
    const expiresAt = Date.now() + 60_000
    expect((await h.json("/api/v1/public",
      { id: PUBLIC_ID, payload: PAYLOAD, expiresAt })).status).toBe(201)
    expect((await h.call("/api/v1/public/" + PUBLIC_ID,
      { method: "DELETE" })).status).toBe(200)
    expect((await h.json("/api/v1/ai/grants", {
      id: OTHER, tokenHash: "a".repeat(64), payload: PAYLOAD,
      noteCount: 1, expiresAt
    })).status).toBe(201)
    expect((await h.call("/api/v1/ai/grants/" + OTHER,
      { method: "DELETE" })).status).toBe(200)
    const widget = await h.call("/api/v1/widget/token", { method: "POST" })
    expect(widget.status).toBe(200)
    expect((await widget.json()).token).toMatch(/^mwt_/)
    expect((await h.call("/api/v1/widget/token",
      { method: "DELETE" })).status).toBe(200)
    expect((await h.json("/api/v1/devices/trust",
      { id: OTHER, name: "Расширение", scope: "inbox" })).status).toBe(200)
    expect((await h.json("/api/v1/devices",
      { id: OTHER, name: "Второе" })).status).toBe(200)
    expect((await h.call("/api/v1/devices/" + OTHER,
      { method: "DELETE" })).status).toBe(200)
  })

  it("full-токен сохраняет обычную работу: синхронизация, publish, rekey, inbox, списки", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const manifest1 = crypto.randomUUID()
    const manifest2 = crypto.randomUUID()
    const put = (id, kind, body) => h.call("/api/v1/objects/" + id, {
      method: "PUT", body, headers: { "X-Muninn-Kind": kind }
    }, token)
    expect((await put(manifest1, "manifest", "m1")).status).toBe(201)
    expect((await h.json("/api/v1/publish", {
      expectedManifestId: null, manifestId: manifest1, generation: 1
    }, token)).status).toBe(200)
    expect((await put(manifest2, "manifest", "m2")).status).toBe(201)
    expect((await h.json("/api/v1/rekey", {
      expectedManifestId: manifest1, manifestId: manifest2,
      generation: 2, header: "new-header"
    }, token)).status).toBe(200)
    expect((await h.call("/api/v1/head2", {}, token)).status).toBe(200)
    expect((await h.call("/api/v1/inbox", {}, token)).status).toBe(200)
    expect((await h.call("/api/v1/devices", {}, token)).status).toBe(200)
    expect((await h.call("/api/v1/public", {}, token)).status).toBe(200)
    expect((await h.call("/api/v1/ai/grants", {}, token)).status).toBe(200)
    const preview = await h.json("/api/v1/link-preview",
      { url: "не url" }, token)
    expect(preview.status).toBe(200)
    // Регистрация самого себя (имя/last_seen) — как раньше.
    expect((await h.json("/api/v1/devices",
      { id: DEVICE, name: "Телефон" }, token)).status).toBe(200)
  })

  it("full-токен обновляет сам себя и удаляет сам себя (выход с устройства)", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const renewed = await h.json("/api/v1/devices/trust",
      { id: DEVICE, name: "Телефон", scope: "full" }, token)
    expect(renewed.status).toBe(200)
    const fresh = (await renewed.json()).token
    expect(fresh).toMatch(/^mdt_/)
    expect((await h.call("/api/v1/head2", {}, token)).status).toBe(401)
    expect((await h.call("/api/v1/head2", {}, fresh)).status).toBe(200)

    expect((await h.call("/api/v1/devices/" + DEVICE,
      { method: "DELETE" }, fresh)).status).toBe(200)
    expect((await h.call("/api/v1/head2", {}, fresh)).status).toBe(401)
  })

  it("cleanup full-токеном не удаляет из зеркала, главным ключом — удаляет", async () => {
    const mirror = new Map()
    const mirrorDeletes = []
    const h = harness({
      BLOB_MIRROR: "webdav",
      WEBDAV_URL: "https://dav.test/root",
      WEBDAV_USER: "u", WEBDAV_PASSWORD: "p"
    })
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const key = decodeURIComponent(new URL(url).pathname)
      if (init.method === "PUT") {
        mirror.set(key, new Uint8Array(init.body).slice())
        return new Response(null, { status: 201 })
      }
      if (init.method === "GET" || init.method === "HEAD") {
        const bytes = mirror.get(key)
        if (!bytes) return new Response(null, { status: 404 })
        return new Response(
          init.method === "GET" ? bytes.slice() : null, { status: 200 })
      }
      if (init.method === "DELETE") {
        mirrorDeletes.push(key)
        mirror.delete(key)
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 201 })
    })
    try {
      const token = await h.deviceToken()
      const manifest = crypto.randomUUID()
      const oldByDevice = crypto.randomUUID()
      const oldByMaster = crypto.randomUUID()
      const put = (id, kind) => h.call("/api/v1/objects/" + id, {
        method: "PUT", body: "bytes-" + id,
        headers: { "X-Muninn-Kind": kind }
      })
      expect((await put(manifest, "manifest")).status).toBe(201)
      expect((await h.json("/api/v1/publish", {
        expectedManifestId: null, manifestId: manifest, generation: 1
      })).status).toBe(200)
      expect((await put(oldByDevice, "note")).status).toBe(201)
      expect((await put(oldByMaster, "note")).status).toBe(201)
      h.sql.prepare(
        "UPDATE cloud_objects SET created_at = 1 WHERE object_id IN (?, ?)")
        .run(oldByDevice, oldByMaster)
      const inMirror = id =>
        [...mirror.keys()].some(k => k.endsWith("/objects/" + id))
      expect(inMirror(oldByDevice)).toBe(true)
      expect(inMirror(oldByMaster)).toBe(true)

      // Обычная GC по реестру устройству разрешена, зеркало цело.
      const byDevice = await h.json("/api/v1/cleanup",
        { deleteIds: [oldByDevice], generation: 1 }, token)
      expect(byDevice.status).toBe(200)
      const byDeviceBody = await byDevice.json()
      expect(byDeviceBody.deleted).toBe(1)
      expect(byDeviceBody.mirrorKept).toBe(1)
      expect(h.kv.has("objects/" + oldByDevice)).toBe(false)
      expect(h.sql.prepare(
        "SELECT COUNT(*) AS n FROM cloud_objects WHERE object_id = ?")
        .get(oldByDevice).n).toBe(0)
      expect(inMirror(oldByDevice)).toBe(true)
      expect(mirrorDeletes.some(k => k.endsWith(oldByDevice))).toBe(false)

      // Главный ключ чистит и зеркало.
      const byMaster = await h.json("/api/v1/cleanup",
        { deleteIds: [oldByMaster], generation: 1 })
      expect(byMaster.status).toBe(200)
      expect((await byMaster.json()).deleted).toBe(1)
      expect(h.kv.has("objects/" + oldByMaster)).toBe(false)
      expect(inMirror(oldByMaster)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
