import { beforeEach, expect, it } from "vitest"
import worker from "./index.js"

// Cloudflare Workers API, которого нет в Node.
if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value: (a, b) => {
      const left = new Uint8Array(a)
      const right = new Uint8Array(b)
      if (left.length !== right.length) return false
      let diff = 0
      for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i]
      return diff === 0
    }
  })
}

const TOKEN = "t".repeat(48)
const deviceId = crypto.randomUUID()

let devices

function statement(sql) {
  return {
    bind(...args) {
      return {
        async run() {
          if (sql.startsWith("INSERT INTO devices")) {
            const [id, name, created, lastSeen] = args
            const existing = devices.get(id)
            devices.set(id, {
              id,
              name,
              created: existing?.created ?? created,
              last_seen: lastSeen
            })
          }
          if (sql.startsWith("DELETE FROM devices")) {
            devices.delete(args[0])
          }
          return { meta: { changes: 1 } }
        },
        async first() {
          return null
        },
        async all() {
          return { results: [] }
        }
      }
    },
    async first() {
      return null
    },
    async all() {
      if (sql.includes("FROM devices")) {
        return {
          results: [...devices.values()]
            .sort((a, b) => b.last_seen - a.last_seen)
        }
      }
      return { results: [] }
    }
  }
}

function env() {
  return {
    MUNINN_ACCESS_TOKEN: TOKEN,
    DB: { prepare: statement },
    VAULT: {
      get: async () => null,
      put: async () => {},
      delete: async () => {}
    },
    ASSETS: { fetch: async () => new Response("asset") }
  }
}

function request(path, init = {}, token = TOKEN) {
  return new Request("https://example.org" + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(init.headers ?? {})
    }
  })
}

beforeEach(() => {
  devices = new Map()
})

it("устройства требуют токен на всех маршрутах", async () => {
  for (const [path, init] of [
    ["/api/v1/devices", {}],
    ["/api/v1/devices", {
      method: "POST",
      body: JSON.stringify({ id: deviceId, name: "Телефон" })
    }],
    ["/api/v1/devices/" + deviceId, { method: "DELETE" }]
  ]) {
    const response = await worker.fetch(
      request(path, init, "wrong"), env())
    expect(response.status).toBe(401)
  }
})

it("регистрация, обновление имени, список и отзыв", async () => {
  const created = await worker.fetch(request("/api/v1/devices", {
    method: "POST",
    body: JSON.stringify({ id: deviceId, name: "Телефон" })
  }), env())
  expect(created.status).toBe(200)

  await worker.fetch(request("/api/v1/devices", {
    method: "POST",
    body: JSON.stringify({ id: deviceId, name: "ПК" })
  }), env())

  const list = await worker.fetch(
    request("/api/v1/devices"), env())
  expect(list.status).toBe(200)
  const body = await list.json()
  expect(body.devices).toHaveLength(1)
  expect(body.devices[0].name).toBe("ПК")
  expect(body.devices[0].lastSeen).toBeGreaterThan(0)

  const removed = await worker.fetch(
    request("/api/v1/devices/" + deviceId, { method: "DELETE" }),
    env())
  expect(removed.status).toBe(200)

  const after = await (
    await worker.fetch(request("/api/v1/devices"), env())
  ).json()
  expect(after.devices).toEqual([])
})

it("некорректные id и имя отклоняются", async () => {
  for (const payload of [
    { id: "not-a-uuid", name: "Телефон" },
    { id: deviceId, name: "   " },
    { id: deviceId, name: "x".repeat(81) }
  ]) {
    const response = await worker.fetch(request("/api/v1/devices", {
      method: "POST",
      body: JSON.stringify(payload)
    }), env())
    expect(response.status).toBe(400)
  }

  const badDelete = await worker.fetch(
    request("/api/v1/devices/nope", { method: "DELETE" }), env())
  expect(badDelete.status).toBe(400)
})
