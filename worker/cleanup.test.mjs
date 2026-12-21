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
const manifestId = crypto.randomUUID()
const oldId = crypto.randomUUID()
const liveId = crypto.randomUUID()

let objects
let vault
let head

function statement(sql) {
  return {
    bind(...args) {
      return {
        async first() {
          if (sql.startsWith("DELETE FROM cloud_objects")) {
            const [id, cutoff, generation] = args
            if (generation !== undefined && generation !== head.generation) {
              return null
            }
            const row = objects.get(id)
            if (!row || row.created_at >= cutoff) return null
            objects.delete(id)
            return { encrypted_size: row.encrypted_size }
          }
          if (sql.includes("FROM cloud_head")) return head
          return null
        },
        async all() {
          if (sql.includes("FROM cloud_objects")) {
            return { results: [...objects.values()] }
          }
          return { results: [] }
        },
        async run() {
          return { meta: { changes: 1 } }
        }
      }
    },
    async first() {
      if (sql.includes("FROM cloud_head")) return head
      return null
    },
    async all() {
      if (sql.includes("FROM cloud_objects")) {
        return { results: [...objects.values()] }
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
      get: async key => vault.get(key) ?? null,
      put: async (key, bytes) => vault.set(key, bytes),
      delete: async key => vault.delete(key)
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

function cleanup(deleteIds, generation = 2, token = TOKEN) {
  return worker.fetch(request("/api/v1/cleanup", {
    method: "POST",
    body: JSON.stringify({ deleteIds, generation })
  }, token), env())
}

beforeEach(() => {
  head = { manifest_id: manifestId, generation: 2, saved_at: 1 }
  objects = new Map([
    ["header", {
      object_id: "header", kind: "header",
      encrypted_size: 10, created_at: 1
    }],
    [manifestId, {
      object_id: manifestId, kind: "manifest",
      encrypted_size: 20, created_at: 2
    }],
    [liveId, {
      object_id: liveId, kind: "note",
      encrypted_size: 30, created_at: 3
    }],
    [oldId, {
      object_id: oldId, kind: "note",
      encrypted_size: 42, created_at: 4
    }]
  ])
  vault = new Map([
    ["objects/header", new Uint8Array(10)],
    ["objects/" + manifestId, new Uint8Array(20)],
    ["objects/" + liveId, new Uint8Array(30)],
    ["objects/" + oldId, new Uint8Array(42)]
  ])
})

it("список объектов требует токен и отдаёт метаданные", async () => {
  const denied = await worker.fetch(
    request("/api/v1/objects", {}, "wrong"), env())
  expect(denied.status).toBe(401)

  const response = await worker.fetch(
    request("/api/v1/objects"), env())
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body.totalBytes).toBe(102)
  expect(body.objects.map(object => object.id)).toContain(oldId)
})

it("cleanup защищает header и текущий манифест, идемпотентен", async () => {
  const response = await cleanup(
    ["header", manifestId, oldId, oldId, crypto.randomUUID()])
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    ok: true,
    deleted: 1,
    skipped: 4,
    freedBytes: 42
  })
  expect(objects.has("header")).toBe(true)
  expect(objects.has(manifestId)).toBe(true)
  expect(objects.has(oldId)).toBe(false)
  expect(vault.has("objects/" + oldId)).toBe(false)

  const again = await cleanup([oldId])
  expect((await again.json()).deleted).toBe(0)
})

it("cleanup проверяет generation, лимит и формат id", async () => {
  expect((await cleanup([oldId], 1)).status).toBe(409)
  expect(objects.has(oldId)).toBe(true)

  expect((await cleanup(Array(501).fill(oldId))).status).toBe(400)
  expect((await cleanup(["../etc/passwd"])).status).toBe(400)
  expect((await cleanup([oldId], 2, "wrong")).status).toBe(401)
})

it("cleanup не трогает свежие объекты параллельного сохранения", async () => {
  const freshId = crypto.randomUUID()
  objects.set(freshId, {
    object_id: freshId, kind: "note",
    encrypted_size: 7, created_at: Date.now()
  })
  vault.set("objects/" + freshId, new Uint8Array(7))

  const response = await cleanup([freshId, oldId])
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body.deleted).toBe(1)
  expect(body.skipped).toBe(1)
  expect(objects.has(freshId)).toBe(true)
  expect(vault.has("objects/" + freshId)).toBe(true)
  expect(objects.has(oldId)).toBe(false)
})
