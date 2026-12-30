import { beforeEach, describe, expect, it } from "vitest"
import worker from "./index.js"

if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value: (a, b) => {
      const l = new Uint8Array(a), r = new Uint8Array(b)
      if (l.length !== r.length) return false
      let d = 0
      for (let i = 0; i < l.length; i++) d |= l[i] ^ r[i]
      return d === 0
    }
  })
}

const TOKEN = "t".repeat(48)
const DEVICE = "11111111-1111-4111-8111-111111111111"
let tokens, devices

// Маленькая имитация D1 под нужные запросы.
function db() {
  return {
    prepare(sql) {
      const run = (args) => ({
        async first() {
          if (sql.includes("FROM device_tokens WHERE token_hash")) {
            return tokens.get(args[0]) ?? null
          }
          return null
        },
        async all() {
          if (sql.includes("FROM devices")) {
            return { results: [...devices.values()].map(d => ({
              ...d,
              scope: [...tokens.values()].find(t => t.device_id === d.id)?.scope ?? null
            })) }
          }
          return { results: [] }
        },
        async run() {
          if (sql.startsWith("INSERT INTO device_tokens")) {
            const [hash, device_id, scope, , last_used, expires_at] = args
            tokens.set(hash, { token_hash: hash, device_id, scope, last_used, expires_at })
          } else if (sql.startsWith("DELETE FROM device_tokens WHERE device_id = ? AND scope")) {
            for (const [k, v] of tokens) if (v.device_id === args[0] && v.scope === args[1]) tokens.delete(k)
          } else if (sql.startsWith("DELETE FROM device_tokens WHERE device_id")) {
            for (const [k, v] of tokens) if (v.device_id === args[0]) tokens.delete(k)
          } else if (sql.startsWith("DELETE FROM device_tokens WHERE token_hash")) {
            tokens.delete(args[0])
          } else if (sql.startsWith("INSERT INTO devices")) {
            devices.set(args[0], { id: args[0], name: args[1], created: args[2], last_seen: args[3] })
          } else if (sql.startsWith("DELETE FROM devices")) {
            devices.delete(args[0])
          } else if (sql.startsWith("UPDATE device_tokens")) {
            const row = tokens.get(args[2]); if (row) { row.last_used = args[0]; row.expires_at = args[1] }
          }
          return { meta: { changes: 1 } }
        }
      })
      return { bind: (...args) => run(args), ...run([]) }
    }
  }
}

const env = () => ({
  MUNINN_ACCESS_TOKEN: TOKEN, DB: db(),
  VAULT: { get: async () => null, put: async () => {}, delete: async () => {} },
  ASSETS: { fetch: async () => new Response("asset") }
})

const call = (path, init = {}, token = TOKEN) => worker.fetch(
  new Request("https://example.org" + path, {
    ...init,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }
  }), env())

async function trust(scope = "full", id = DEVICE) {
  const r = await call("/api/v1/devices/trust", {
    method: "POST", body: JSON.stringify({ id, name: "Телефон", scope })
  })
  return { status: r.status, body: await r.json() }
}

beforeEach(() => { tokens = new Map(); devices = new Map() })

describe("доверенные устройства", () => {
  it("выдают токен после полного входа; токен даёт доступ без главного ключа", async () => {
    const { status, body } = await trust()
    expect(status).toBe(200)
    expect(body.token).toMatch(/^mdt_[A-Za-z0-9_-]{43}$/)
    expect(body.expiresAt).toBeGreaterThan(Date.now())

    const r = await call("/api/v1/head2", {}, body.token)
    expect(r.status).toBe(200)
  })

  it("в базе хранится только хэш токена", async () => {
    const { body } = await trust()
    expect([...tokens.keys()].some(k => k === body.token)).toBe(false)
    expect([...tokens.keys()][0]).toMatch(/^[0-9a-f]{64}$/)
  })

  it("удаление устройства сразу отзывает токен", async () => {
    const { body } = await trust()
    expect((await call("/api/v1/head2", {}, body.token)).status).toBe(200)
    await call("/api/v1/devices/" + DEVICE, { method: "DELETE" })
    expect((await call("/api/v1/head2", {}, body.token)).status).toBe(401)
  })

  it("просроченный токен отвергается и удаляется", async () => {
    const { body } = await trust()
    for (const row of tokens.values()) row.expires_at = Date.now() - 1
    expect((await call("/api/v1/head2", {}, body.token)).status).toBe(401)
    expect(tokens.size).toBe(0)
  })

  it("повторная выдача заменяет прежний токен устройства", async () => {
    const first = await trust()
    const second = await trust()
    expect((await call("/api/v1/head2", {}, first.body.token)).status).toBe(401)
    expect((await call("/api/v1/head2", {}, second.body.token)).status).toBe(200)
  })

  it("токен области inbox не читает хранилище и не выдаёт новых токенов", async () => {
    const clip = await trust("inbox", "22222222-2222-4222-8222-222222222222")
    expect((await call("/api/v1/head2", {}, clip.body.token)).status).toBe(403)
    expect((await call("/api/v1/objects", {}, clip.body.token)).status).toBe(403)
    const r = await call("/api/v1/devices/trust", {
      method: "POST", body: JSON.stringify({ id: DEVICE, name: "x" })
    }, clip.body.token)
    expect(r.status).toBe(403)
  })

  it("1.0.36: токен расширению выпускает и доверенное устройство", async () => {
    const device = await trust()
    // 1.0.15 H3 запрещала это главному ключу в пользу, но сессия
    // доверенного устройства главный ключ ввести не даёт, и
    // клиппер подключить было нельзя. Теперь inbox-токен
    // привязан к выпустившему устройству и отзывается вместе с
    // ним (подробно — clipper-token.test.mjs), а клиент перед
    // выпуском проверяет мастер-пароль локально, как при QR.
    const byDevice = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({
        id: "33333333-3333-4333-8333-333333333333", name: "Расширение", scope: "inbox"
      })
    }, device.body.token)
    expect(byDevice.status).toBe(200)
    const byMaster = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({
        id: "33333333-3333-4333-8333-333333333333", name: "Расширение", scope: "inbox"
      })
    })
    expect(byMaster.status).toBe(200)
  })

  it("1.0.6: full-токен не выпускает full-токен другому устройству", async () => {
    const device = await trust()
    const other = "44444444-4444-4444-8444-444444444444"
    // Обход отзыва: заранее выпущенный второй токен запрещён.
    const denied = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({ id: other, name: "Второе", scope: "full" })
    }, device.body.token)
    expect(denied.status).toBe(403)
    // 1.0.15: код уточнён до ADMIN_ONLY (был SCOPE_DENIED).
    expect((await denied.json()).code).toBe("ADMIN_ONLY")
    // Самообновление тем же устройством разрешено.
    const self = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({ id: DEVICE, name: "Телефон", scope: "full" })
    }, device.body.token)
    expect(self.status).toBe(200)
    // Главный ключ подключает новое устройство.
    const byMaster = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({ id: other, name: "Второе", scope: "full" })
    })
    expect(byMaster.status).toBe(200)
  })

  it("мусорные токены и неверные данные отклоняются", async () => {
    expect((await call("/api/v1/head2", {}, "mdt_" + "a".repeat(43))).status).toBe(401)
    expect((await call("/api/v1/head2", {}, "x".repeat(300))).status).toBe(401)
    const bad = await call("/api/v1/devices/trust", {
      method: "POST", body: JSON.stringify({ id: "не-uuid", name: "x" })
    })
    expect(bad.status).toBe(400)
  })
})
