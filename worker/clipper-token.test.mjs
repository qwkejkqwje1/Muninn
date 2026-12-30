import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "./index.js"

// 1.0.36: клиппер не подключался с доверенного устройства.
// Сессия после входа с «запомнить устройство» всегда идёт
// full-токеном устройства (admin=false), а inbox-токен другому
// UUID выпускал только главный ключ, который ввести было негде.
// Теперь доверенное устройство выпускает inbox-токен само
// (клиент перед этим проверяет мастер-пароль локально, как QR),
// токен привязан issued_by_device_id и умирает с выпустившим.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const MASTER = "m".repeat(48)
const DEVICE = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const CLIPPER = "33333333-3333-4333-8333-333333333333"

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
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: MASTER }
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
  return { sql, env, call, json, deviceToken }
}

describe("1.0.36: inbox-токен клиппера с доверенного устройства", () => {
  it("full-токен выпускает inbox другому UUID, токен привязан к выпустившему", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const res = await h.json("/api/v1/devices/trust",
      { id: CLIPPER, name: "Расширение Chrome", scope: "inbox" }, token)
    expect(res.status).toBe(200)
    const issued = await res.json()
    expect(issued.token).toMatch(/^mdt_/)
    const row = h.sql.prepare(
      "SELECT scope, issued_by_device_id FROM device_tokens " +
      "WHERE device_id = ?").get(CLIPPER)
    expect(row.scope).toBe("inbox")
    expect(row.issued_by_device_id).toBe(DEVICE)
    // Токен клиппера: список папок читать можно, хранилище — нет.
    expect((await h.call("/api/v1/clipper/targets", {},
      issued.token)).status).toBe(200)
    expect((await h.call("/api/v1/head2", {}, issued.token)).status)
      .toBe(403)
    // И сам он токены не выпускает.
    expect((await h.json("/api/v1/devices/trust",
      { id: OTHER, name: "Ещё", scope: "inbox" },
      issued.token)).status).toBe(403)
  })

  it("full другому устройству доверенному по-прежнему запрещён", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const res = await h.json("/api/v1/devices/trust",
      { id: OTHER, name: "Второе", scope: "full" }, token)
    expect(res.status).toBe(403)
    expect((await res.json()).code).toBe("ADMIN_ONLY")
  })

  it("inbox поверх существующего доверенного устройства не перевыпускается", async () => {
    const h = harness()
    const token = await h.deviceToken()
    await h.deviceToken(OTHER)
    const res = await h.json("/api/v1/devices/trust",
      { id: OTHER, name: "Расширение Chrome", scope: "inbox" }, token)
    expect(res.status).toBe(409)
  })

  it("отзыв выпустившего устройства убивает токен клиппера", async () => {
    const h = harness()
    const token = await h.deviceToken()
    const res = await h.json("/api/v1/devices/trust",
      { id: CLIPPER, name: "Расширение Chrome", scope: "inbox" }, token)
    const clipperToken = (await res.json()).token
    expect((await h.call("/api/v1/clipper/targets", {},
      clipperToken)).status).toBe(200)
    // Устройство удаляет само себя (выход/забыть устройство).
    expect((await h.call("/api/v1/devices/" + DEVICE,
      { method: "DELETE" }, token)).status).toBe(200)
    expect((await h.call("/api/v1/clipper/targets", {},
      clipperToken)).status).toBe(401)
  })

  it("главный ключ выпускает inbox без issued_by, как раньше", async () => {
    const h = harness()
    const res = await h.json("/api/v1/devices/trust",
      { id: CLIPPER, name: "Расширение Chrome", scope: "inbox" })
    expect(res.status).toBe(200)
    const row = h.sql.prepare(
      "SELECT issued_by_device_id FROM device_tokens " +
      "WHERE device_id = ?").get(CLIPPER)
    expect(row.issued_by_device_id).toBeNull()
  })
})
