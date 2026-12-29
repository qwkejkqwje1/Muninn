import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it } from "vitest"
import worker from "./index.js"

// 1.0.29 QR-сопряжение: одноразовый код, подтверждение только
// создателем, пакет отдаётся один раз, в базе нет открытых секретов.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const MASTER = "m".repeat(48)
const OLD = "11111111-1111-4111-8111-111111111111"
const OTHER = "22222222-2222-4222-8222-222222222222"
const NEW = "33333333-3333-4333-8333-333333333333"
const VAULT = "44444444-4444-4444-8444-444444444444"
const PAYLOAD = JSON.stringify({
  v: 1, epk: "A".repeat(122), iv: "B".repeat(16), cipher: "C".repeat(200)
})

function harness() {
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort()) {
    sql.exec(readFileSync("migrations/" + f, "utf8"))
  }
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
  const env = {
    DB,
    VAULT: {
      put: async () => {}, get: async () => null, delete: async () => {}
    },
    MUNINN_ACCESS_TOKEN: MASTER
  }
  const call = (path, init = {}, token) => worker.fetch(
    new Request("https://x.test" + path, {
      ...init,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "Content-Type": "application/json",
        ...init.headers
      }
    }), env, {})
  const json = (path, body, token, headers) =>
    call(path, { method: "POST", body: JSON.stringify(body), headers }, token)
  async function deviceToken(id = OLD) {
    const res = await json("/api/v1/devices/trust",
      { id, name: "Старое", scope: "full" }, MASTER)
    expect(res.status).toBe(200)
    return (await res.json()).token
  }
  async function create(token) {
    const res = await json("/api/v1/pairing", { vaultId: VAULT }, token)
    expect(res.status).toBe(201)
    return res.json()
  }
  const claimBody = (created, secret = "s".repeat(43)) => ({
    id: created.id,
    code: created.code,
    deviceId: NEW,
    name: "Новое устройство",
    publicKey: "A".repeat(122),
    claimSecretHash: secret
  })
  return { sql, env, call, json, deviceToken, create, claimBody }
}

async function sha256Hex(text) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))
  return Array.from(hash).map(b => b.toString(16).padStart(2, "0")).join("")
}

describe("1.0.29 QR-сопряжение", () => {
  it("полный путь: код одноразовый, пакет один раз, токен работает", async () => {
    const h = harness()
    const oldToken = await h.deviceToken()
    const created = await h.create(oldToken)
    expect(created.code).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(created.expiresAt).toBeGreaterThan(Date.now())
    expect(created.expiresAt).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000)

    // В базе только хэш кода.
    const row = h.sql.prepare(
      "SELECT * FROM device_pairings WHERE id = ?").get(created.id)
    expect(row.code_hash).toBe(await sha256Hex(created.code))
    expect(JSON.stringify(row)).not.toContain(created.code)

    const secret = "claim-secret-" + "x".repeat(32)
    const body = h.claimBody(created, await sha256Hex(secret))
    const claimed = await h.json("/api/v1/pairing/claim", body)
    expect(claimed.status).toBe(200)
    expect((await claimed.json()).vaultId).toBe(VAULT)
    // Тот же код второй раз не срабатывает.
    expect((await h.json("/api/v1/pairing/claim", body)).status).toBe(401)

    const status = await h.call(
      "/api/v1/pairing/status?id=" + created.id, {}, oldToken)
    expect(status.status).toBe(200)
    const statusBody = await status.json()
    expect(statusBody.status).toBe("claimed")
    expect(statusBody.claim.name).toBe("Новое устройство")

    // До подтверждения пакета нет.
    const early = await h.json("/api/v1/pairing/result",
      { id: created.id, claimSecret: secret })
    expect((await early.json()).status).toBe("claimed")

    const newToken = "mdt_" + "n".repeat(43)
    const approved = await h.json("/api/v1/pairing/approve", {
      id: created.id,
      tokenHash: await sha256Hex(newToken),
      payload: PAYLOAD
    }, oldToken)
    expect(approved.status).toBe(200)

    // В базе нет открытого токена, только хэш и шифротекст пакета.
    const stored = h.sql.prepare(
      "SELECT * FROM device_pairings WHERE id = ?").get(created.id)
    expect(stored.payload).toBe(PAYLOAD)
    expect(JSON.stringify(stored)).not.toContain(newToken)
    const tokenRow = h.sql.prepare(
      "SELECT * FROM device_tokens WHERE device_id = ?").get(NEW)
    expect(tokenRow.token_hash).toBe(await sha256Hex(newToken))
    expect(tokenRow.issued_by_device_id).toBe(OLD)

    // Чужой секрет пакет не забирает, свой — ровно один раз.
    expect((await h.json("/api/v1/pairing/result",
      { id: created.id, claimSecret: "z".repeat(43) })).status).toBe(401)
    const result = await h.json("/api/v1/pairing/result",
      { id: created.id, claimSecret: secret })
    expect(result.status).toBe(200)
    expect((await result.json()).payload).toBe(PAYLOAD)
    expect((await h.json("/api/v1/pairing/result",
      { id: created.id, claimSecret: secret })).status).toBe(410)
    const after = h.sql.prepare(
      "SELECT * FROM device_pairings WHERE id = ?").get(created.id)
    expect(after.status).toBe("consumed")
    expect(after.payload).toBeNull()

    // Токен нового устройства даёт полный доступ.
    expect((await h.call("/api/v1/head2", {}, newToken)).status).toBe(200)
    // Отзыв выпустившего устройства отзывает и сопряжённое.
    expect((await h.call("/api/v1/devices/" + OLD,
      { method: "DELETE" }, MASTER)).status).toBe(200)
    expect((await h.call("/api/v1/head2", {}, newToken)).status).toBe(401)
  })

  it("чужое устройство не видит и не подтверждает заявку", async () => {
    const h = harness()
    const oldToken = await h.deviceToken()
    const otherToken = await h.deviceToken(OTHER)
    const created = await h.create(oldToken)
    const secret = "claim-secret-" + "y".repeat(32)
    await h.json("/api/v1/pairing/claim",
      h.claimBody(created, await sha256Hex(secret)))

    expect((await h.call(
      "/api/v1/pairing/status?id=" + created.id, {}, otherToken)).status)
      .toBe(404)
    expect((await h.json("/api/v1/pairing/approve", {
      id: created.id,
      tokenHash: await sha256Hex("mdt_" + "n".repeat(43)),
      payload: PAYLOAD
    }, otherToken)).status).toBe(404)
    expect((await h.json("/api/v1/pairing/cancel",
      { id: created.id }, otherToken)).status).toBe(404)
    // Без токена создание/подтверждение закрыты.
    expect((await h.json("/api/v1/pairing", { vaultId: VAULT })).status)
      .toBe(401)
    // Заявка жива и подтверждается создателем.
    expect((await h.json("/api/v1/pairing/approve", {
      id: created.id,
      tokenHash: await sha256Hex("mdt_" + "n".repeat(43)),
      payload: PAYLOAD
    }, oldToken)).status).toBe(200)
  })

  it("истёкший код и отмена не дают заявку и пакет", async () => {
    const h = harness()
    const oldToken = await h.deviceToken()
    const created = await h.create(oldToken)
    h.sql.prepare(
      "UPDATE device_pairings SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1, created.id)
    const secret = "claim-secret-" + "q".repeat(32)
    expect((await h.json("/api/v1/pairing/claim",
      h.claimBody(created, await sha256Hex(secret)))).status).toBe(401)

    const second = await h.create(oldToken)
    await h.json("/api/v1/pairing/claim",
      h.claimBody(second, await sha256Hex(secret)))
    expect((await h.json("/api/v1/pairing/cancel",
      { id: second.id }, oldToken)).status).toBe(200)
    expect((await h.json("/api/v1/pairing/result",
      { id: second.id, claimSecret: secret })).status).toBe(410)
    expect((await h.json("/api/v1/pairing/approve", {
      id: second.id,
      tokenHash: await sha256Hex("mdt_" + "n".repeat(43)),
      payload: PAYLOAD
    }, oldToken)).status).toBe(409)
  })

  it("неверный код сжигает заявку после лимита попыток, IP лимитируется", async () => {
    const h = harness()
    const oldToken = await h.deviceToken()
    const created = await h.create(oldToken)
    const secretHash = await sha256Hex("claim-secret-" + "w".repeat(32))
    for (let i = 0; i < 10; i++) {
      const res = await h.json("/api/v1/pairing/claim", {
        ...h.claimBody(created, secretHash), code: "B".repeat(43)
      })
      expect(res.status).toBe(401)
    }
    // Даже верный код после лимита не проходит.
    expect((await h.json("/api/v1/pairing/claim",
      h.claimBody(created, secretHash))).status).toBe(401)

    // Неудачи с одного IP упираются в 429.
    const headers = { "CF-Connecting-IP": "203.0.113.7" }
    let last = 0
    for (let i = 0; i < 25 && last !== 429; i++) {
      const res = await h.json("/api/v1/pairing/claim", {
        ...h.claimBody(created, secretHash),
        id: crypto.randomUUID(), code: "C".repeat(43)
      }, undefined, headers)
      last = res.status
    }
    expect(last).toBe(429)
  })

  it("заявка с ID доверенного устройства не заменяет его токен", async () => {
    const h = harness()
    const oldToken = await h.deviceToken()
    const created = await h.create(oldToken)
    const res = await h.json("/api/v1/pairing/claim", {
      ...h.claimBody(created, await sha256Hex("claim-secret-" + "e".repeat(32))),
      deviceId: OLD
    })
    expect(res.status).toBe(409)
    expect((await h.call("/api/v1/head2", {}, oldToken)).status).toBe(200)
  })

  it("главный ключ тоже создаёт сопряжение, токен без issued_by", async () => {
    const h = harness()
    const created = await h.create(MASTER)
    const secret = "claim-secret-" + "m".repeat(32)
    await h.json("/api/v1/pairing/claim",
      h.claimBody(created, await sha256Hex(secret)))
    const newToken = "mdt_" + "k".repeat(43)
    expect((await h.json("/api/v1/pairing/approve", {
      id: created.id,
      tokenHash: await sha256Hex(newToken),
      payload: PAYLOAD
    }, MASTER)).status).toBe(200)
    const tokenRow = h.sql.prepare(
      "SELECT * FROM device_tokens WHERE device_id = ?").get(NEW)
    expect(tokenRow.issued_by_device_id).toBeNull()
    expect((await h.call("/api/v1/head2", {}, newToken)).status).toBe(200)
  })
})
