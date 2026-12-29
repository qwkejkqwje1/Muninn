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
let failVaultDeleteFor

function statement(sql) {
  return {
    bind(...args) {
      return {
        async first() {
          if (sql.includes("FROM cloud_head")) return head
          return null
        },
        async all() {
          if (sql.startsWith("DELETE FROM cloud_objects")) {
            const hasGeneration = sql.includes("EXISTS")
            const generation = hasGeneration
              ? args[args.length - 1] : undefined
            const cutoff = hasGeneration
              ? args[args.length - 2] : args[args.length - 1]
            const ids = args.slice(0, hasGeneration
              ? args.length - 2 : args.length - 1)
            if (generation !== undefined &&
                generation !== head.generation) {
              return { results: [] }
            }
            const claimed = []
            for (const id of ids) {
              const row = objects.get(id)
              if (!row || row.created_at >= cutoff) continue
              objects.delete(id)
              claimed.push({ ...row })
            }
            return { results: claimed }
          }
          if (sql.includes("FROM cloud_objects")) {
            const rows = [...objects.values()]
            return { results: sql.includes("kind = 'manifest'")
              ? rows.filter(r => r.kind === "manifest")
                .map(r => ({ ...r, published_at: r.created_at }))
              : rows }
          }
          return { results: [] }
        },
        async run() {
          if (sql.startsWith("INSERT INTO cloud_objects")) {
            const [object_id, kind, encrypted_size,
              content_sha256, created_at] = args
            if (!objects.has(object_id)) {
              objects.set(object_id, {
                object_id, kind, encrypted_size,
                content_sha256, created_at
              })
            }
          }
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
      delete: async key => {
        if (failVaultDeleteFor && key === "objects/" + failVaultDeleteFor) {
          throw new Error("KV delete failed")
        }
        vault.delete(key)
      }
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
  failVaultDeleteFor = null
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
    failed: 0,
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

  // 1.0.6: без generation проверка свежести не обходится.
  const noGeneration = await worker.fetch(request("/api/v1/cleanup", {
    method: "POST", body: JSON.stringify({ deleteIds: [oldId] })
  }), env())
  expect(noGeneration.status).toBe(400)
  expect(objects.has(oldId)).toBe(true)

  expect((await cleanup(Array(21).fill(oldId))).status).toBe(400)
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

it("cleanup: физическая ошибка возвращает объект в реестр для повтора", async () => {
  failVaultDeleteFor = oldId
  const response = await cleanup([oldId])
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body.deleted).toBe(0)
  expect(body.failed).toBe(1)
  expect(body.freedBytes).toBe(0)
  // Строка реестра на месте: следующая сборка мусора повторит.
  expect(objects.has(oldId)).toBe(true)
  expect(vault.has("objects/" + oldId)).toBe(true)

  failVaultDeleteFor = null
  const retry = await cleanup([oldId])
  const retryBody = await retry.json()
  expect(retryBody.deleted).toBe(1)
  expect(retryBody.failed).toBe(0)
  expect(objects.has(oldId)).toBe(false)
  expect(vault.has("objects/" + oldId)).toBe(false)
})

it("cleanup: пачка в пределах лимита подзапросов удаляется целиком", async () => {
  const ids = []
  for (let i = 0; i < 10; i++) {
    const id = crypto.randomUUID()
    ids.push(id)
    objects.set(id, {
      object_id: id, kind: "attachment",
      encrypted_size: 100, created_at: 5
    })
    vault.set("objects/" + id, new Uint8Array(100))
  }
  const response = await cleanup(ids)
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body.deleted).toBe(10)
  expect(body.failed).toBe(0)
  expect(body.freedBytes).toBe(1000)
  for (const id of ids) {
    expect(objects.has(id)).toBe(false)
    expect(vault.has("objects/" + id)).toBe(false)
  }
})
