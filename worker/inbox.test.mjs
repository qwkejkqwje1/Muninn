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

const TOKEN = "k".repeat(48)
const DEVICE = "22222222-2222-4222-8222-222222222222"
let tokens, devices, inbox

function db() {
  return {
    prepare(sql) {
      const exec = (args) => ({
        async first() {
          if (sql.includes("FROM device_tokens WHERE token_hash")) {
            return tokens.get(args[0]) ?? null
          }
          if (sql.includes("COUNT(*) AS cnt FROM inbox_items")) {
            return { cnt: inbox.size }
          }
          return null
        },
        async all() {
          if (sql.includes("FROM inbox_items")) {
            return {
              results: [...inbox.values()].sort((a, b) => a.created_at - b.created_at)
            }
          }
          return { results: [] }
        },
        async run() {
          if (sql.startsWith("CREATE TABLE")) {
            return { meta: { changes: 0 } }
          } else if (sql.startsWith("INSERT INTO device_tokens")) {
            const [hash, device_id, scope, , last_used, expires_at] = args
            tokens.set(hash, { token_hash: hash, device_id, scope, last_used, expires_at })
          } else if (sql.startsWith("DELETE FROM device_tokens")) {
            for (const [k, v] of tokens) if (v.device_id === args[0]) tokens.delete(k)
          } else if (sql.startsWith("INSERT INTO devices")) {
            devices.set(args[0], { id: args[0], name: args[1], created: args[2], last_seen: args[3] })
          } else if (sql.startsWith("INSERT INTO inbox_items")) {
            const [id, device_id, kind, title, body, folder, tags, created_at] = args
            inbox.set(id, { id, device_id, kind, title, body, folder, tags, created_at })
          } else if (sql.startsWith("DELETE FROM inbox_items WHERE id")) {
            const existed = inbox.delete(args[0])
            return { meta: { changes: existed ? 1 : 0 } }
          }
          return { meta: { changes: 1 } }
        }
      })
      return { bind: (...args) => exec(args), ...exec([]) }
    }
  }
}

const env = () => ({
  MUNINN_ACCESS_TOKEN: TOKEN,
  DB: db(),
  VAULT: { get: async () => null, put: async () => {}, delete: async () => {} },
  ASSETS: { fetch: async () => new Response("asset") }
})

const call = (path, init = {}, token = TOKEN) => worker.fetch(
  new Request("https://muninn.example" + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    }
  }),
  env()
)

beforeEach(() => {
  tokens = new Map()
  devices = new Map()
  inbox = new Map()
})

describe("Внешний Inbox API (/api/v1/inbox)", () => {
  it("токен области inbox может добавлять задачи и заметки, но не может читать хранилище или очередь", async () => {
    const issuedRes = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({ id: DEVICE, name: "Мой Python-скрипт", scope: "inbox" })
    })
    const { token: apiKey } = await issuedRes.json()
    expect(apiKey).toMatch(/^mdt_/)

    // Добавление задачи через внешний API
    const postRes = await call("/api/v1/inbox", {
      method: "POST",
      body: JSON.stringify({
        text: "Проверить бэкап завтра !!",
        mode: "task",
        folder: "Работа",
        tags: ["авто"]
      })
    }, apiKey)
    expect(postRes.status).toBe(201)
    const created = await postRes.json()
    expect(created.ok).toBe(true)
    expect(created.mode).toBe("task")

    // Попытка прочитать очередь или хранилище тем же API-ключом запрещена (403)
    const readInbox = await call("/api/v1/inbox", { method: "GET" }, apiKey)
    expect(readInbox.status).toBe(403)
    const readVault = await call("/api/v1/head2", { method: "GET" }, apiKey)
    expect(readVault.status).toBe(403)

    // Полный доступ (само приложение Muninn) забирает очередь и подтверждает удаление
    const listRes = await call("/api/v1/inbox", { method: "GET" })
    expect(listRes.status).toBe(200)
    const list = await listRes.json()
    expect(list.items).toHaveLength(1)
    expect(list.items[0].body).toBe("Проверить бэкап завтра !!")
    expect(list.items[0].tags).toEqual(["авто"])

    const ackRes = await call("/api/v1/inbox/ack", {
      method: "POST",
      body: JSON.stringify({ ids: [created.id] })
    })
    expect(ackRes.status).toBe(200)
    expect((await ackRes.json()).deleted).toBe(1)

    const after = await (await call("/api/v1/inbox", { method: "GET" })).json()
    expect(after.items).toHaveLength(0)
  })

  it("отклоняет пустые запросы с 400", async () => {
    const res = await call("/api/v1/inbox", {
      method: "POST",
      body: JSON.stringify({ text: "   " })
    })
    expect(res.status).toBe(400)
  })
})
