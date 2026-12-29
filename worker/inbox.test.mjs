import { beforeEach, describe, expect, it } from "vitest"
import { issueWidgetToken } from "./access.js"
import { readFileSync } from "node:fs"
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
let tokens, devices, inbox, statements
const SEALED = "MUNINN-SEALED-V1:QUJD:REVG:R0hJ"
const WIDGET = "MUNINN-WIDGET-V1:QUJDREVG"

function db() {
  return {
    prepare(sql) {
      statements.push(sql)
      const exec = (args) => ({
        async first() {
          if (sql.includes("FROM device_tokens WHERE token_hash")) {
            return tokens.get(args[0]) ?? null
          }
          if (sql.includes("COUNT(*) AS cnt FROM inbox_items")) {
            return { cnt: inbox.size }
          }
          if (sql.includes("COUNT(*) AS n FROM inbox_items")) {
            return { n: inbox.size }
          }
          if (sql.includes("FROM clipper_targets")) {
            return globalThis.__clipperPayload
              ? { payload: globalThis.__clipperPayload } : null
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
          } else if (sql.startsWith("INSERT INTO clipper_targets")) {
            globalThis.__clipperPayload = args[0]
          } else if (sql.startsWith("INSERT INTO inbox_items")) {
            const [id, device_id, kind, body, created_at, max] = args
            if (inbox.size >= max) return { meta: { changes: 0 } }
            inbox.set(id, { id, device_id, kind, title: "", body,
              folder: "", tags: "[]", created_at })
          } else if (sql.startsWith("DELETE FROM inbox_items WHERE id IN")) {
            expect(args.length).toBeLessThanOrEqual(100)
            let changes = 0
            for (const id of args) if (inbox.delete(id)) changes++
            return { meta: { changes } }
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
  statements = []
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
        body: SEALED,
        mode: "task"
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
    expect(list.items[0].body).toBe(SEALED)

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

const post = (body, token) =>
  call("/api/v1/inbox", { method: "POST", body: JSON.stringify(body) }, token)

describe("Inbox принимает только шифротекст (0.1)", () => {
  it.each([
    ["открытый text", { text: "секрет" }],
    ["открытый body", { body: "секрет" }],
    ["один префикс и открытый текст", { body: "MUNINN-SEALED-V1:секрет" }],
    ["открытый title рядом с конвертом", { body: SEALED, title: "секрет" }],
    ["открытая folder", { body: SEALED, folder: "Работа" }],
    ["открытые tags", { body: SEALED, tags: ["секрет"] }]
  ])("%s: отказ, в D1 пусто", async (_, payload) => {
    const res = await post(payload)
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("PLAINTEXT_REJECTED")
    expect(inbox.size).toBe(0)
  })

  it("sealed и команда виджета проходят", async () => {
    expect((await post({ body: SEALED })).status).toBe(201)
    expect((await post({ body: WIDGET })).status).toBe(201)
    expect(inbox.size).toBe(2)
  })
})

describe("Лимиты и запросы inbox (0.2)", () => {
  it("201-я запись отклонена, в том числе при параллельной вставке", async () => {
    for (let i = 0; i < 199; i++) inbox.set("x" + i, { created_at: i })
    const results = await Promise.all([post({ body: SEALED }), post({ body: SEALED })])
    expect(results.map(r => r.status).sort()).toEqual([201, 429])
    expect(inbox.size).toBe(200)
  })

  it("клиппер: список папок читает inbox-токен, пишет только полный доступ", async () => {
    globalThis.__clipperPayload = undefined
    const put = await call("/api/v1/clipper/targets", {
      method: "PUT", body: "iv:cipher"
    })
    expect(put.status).toBe(200)
    const issuedRes = await call("/api/v1/devices/trust", {
      method: "POST",
      body: JSON.stringify({ id: DEVICE, name: "Расширение Chrome", scope: "inbox" })
    })
    const { token: apiKey } = await issuedRes.json()
    const get = await call("/api/v1/clipper/targets", { method: "GET" }, apiKey)
    expect(get.status).toBe(200)
    const data = await get.json()
    expect(data.payload).toBe("iv:cipher")
    expect(data.pending).toBe(0)
    const putDenied = await call("/api/v1/clipper/targets", {
      method: "PUT", body: "x:y"
    }, apiKey)
    expect(putDenied.status).toBe(403)
  })

  it("предел считается в байтах, а не в символах", async () => {
    // 460 000 символов кириллицы — это 920 000 байт.
    const res = await post({ body: "MUNINN-SEALED-V1:" + "я".repeat(460_000) })
    expect(res.status).toBe(413)
  })

  it("пачка ack уходит не более чем по 100 id, DDL на запросе нет", async () => {
    const ids = Array.from({ length: 200 }, () => crypto.randomUUID())
    for (const id of ids) inbox.set(id, { created_at: 1 })
    await post({ body: SEALED })
    statements = []
    const res = await call("/api/v1/inbox/ack",
      { method: "POST", body: JSON.stringify({ ids }) })
    expect((await res.json()).deleted).toBe(200)
    expect(statements.filter(s => s.startsWith("DELETE"))).toHaveLength(2)
    expect(statements.some(s => s.startsWith("CREATE"))).toBe(false)
  })
})

describe("Матрица «маршрут × область» (0.5)", () => {
  // Все маршруты API, кроме приёма в inbox и фида виджета (они ниже).
  const ROUTES = [
    ["GET", "/api/v1/head"], ["GET", "/api/v1/head2"],
    ["GET", "/api/v1/vault"], ["PUT", "/api/v1/vault"],
    ["GET", "/api/v1/inbox"], ["POST", "/api/v1/inbox/ack"],
    ["GET", "/api/v1/devices"], ["POST", "/api/v1/devices"],
    ["POST", "/api/v1/devices/trust"], ["DELETE", "/api/v1/devices/" + DEVICE],
    ["GET", "/api/v1/objects"], ["POST", "/api/v1/objects/exists"],
    ["GET", "/api/v1/restore-points"],
    ["PUT", "/api/v1/objects/" + DEVICE], ["GET", "/api/v1/objects/" + DEVICE],
    ["DELETE", "/api/v1/objects/" + DEVICE],
    ["POST", "/api/v1/widget/token"], ["DELETE", "/api/v1/widget/token"],
    ["PUT", "/api/v1/widget/tasks"], ["POST", "/api/v1/link-preview"],
    ["GET", "/api/v1/usage"], ["GET", "/api/v1/backends"],
    ["POST", "/api/v1/backends/test"], ["POST", "/api/v1/mirror/sync"],
    ["GET", "/api/v1/mirror/registry"], ["GET", "/api/v1/mirror/list"],
    ["POST", "/api/v1/signal/ticket"], ["POST", "/api/v1/publish"],
    ["POST", "/api/v1/rekey"], ["POST", "/api/v1/cleanup"],
    ["GET", "/api/v1/storage"], ["PUT", "/api/v1/clipper/targets"], ["GET", "/api/v1/access"],
    // 1.0 внешний контур: управление только полным доступом.
    ["POST", "/api/v1/public"], ["GET", "/api/v1/public"],
    ["DELETE", "/api/v1/public/AbCdEfGhIjKlMnOpQrStUv"],
    ["POST", "/api/v1/ai/grants"], ["GET", "/api/v1/ai/grants"],
    ["DELETE", "/api/v1/ai/grants/" + DEVICE],
    // 1.0.29 QR-сопряжение: управление только полным доступом,
    // заявка/получение по одноразовому коду — вне матрицы ниже.
    ["POST", "/api/v1/pairing"],
    ["GET", "/api/v1/pairing/status"],
    ["POST", "/api/v1/pairing/approve"],
    ["POST", "/api/v1/pairing/cancel"]
  ]

  it("в матрице есть каждый маршрут из исходника воркера", () => {
    const source = readFileSync("worker/index.ts", "utf8")
    const declared = [...source.matchAll(/["'](\/api\/v1\/[\w/-]*)["']/g)]
      .map(match => match[1])
    // Сокет сигнала авторизуется одноразовым билетом, а не токеном.
    // Чтение публичного снимка — по неугадываемому id без авторизации,
    // AI-пакет — по собственному токену mai_…; оба вне матрицы областей
    // и покрыты worker/external.test.mjs.
    const known = [...ROUTES.map(route => route[1]),
      "/api/v1/inbox", "/api/v1/widget/tasks", "/api/v1/signal/ws",
      "/api/v1/public/AbCdEfGhIjKlMnOpQrStUv", "/api/v1/ai/package",
      "/api/v1/pairing/claim", "/api/v1/pairing/result"]
    const missing = declared.filter(path => path.endsWith("/")
      ? !known.some(k => k.startsWith(path))
      : !known.includes(path))
    expect(declared.length).toBeGreaterThan(20)
    expect(missing).toEqual([])
  })

  async function tokenFor(scope) {
    if (scope === "inbox") {
      const res = await call("/api/v1/devices/trust", {
        method: "POST",
        body: JSON.stringify({ id: DEVICE, name: "бот", scope })
      })
      return (await res.json()).token
    }
    const shared = env()
    const rows = new Map()
    shared.DB = { prepare: sql => ({ bind: (...args) => ({
      run: async () => {
        if (sql.startsWith("INSERT INTO widget_tokens")) rows.set(args[0],
          { last_used: args[2], expires_at: args[3] })
        return { meta: { changes: 1 } }
      },
      first: async () => rows.get(args[0]) ?? null
    }), run: async () => ({}) }) }
    const { token } = await issueWidgetToken(shared)
    return { token, shared }
  }

  it("inbox-токену закрыто всё, кроме приёма", async () => {
    const token = await tokenFor("inbox")
    for (const [method, path] of [...ROUTES, ["GET", "/api/v1/widget/tasks"]]) {
      const res = await call(path, { method }, token)
      expect([method, path, res.status]).toEqual([method, path, 403])
    }
  })

  it("widget-токен: только свой фид и свои команды", async () => {
    const { token, shared } = await tokenFor("widget")
    const as = (method, path, body) => worker.fetch(
      new Request("https://muninn.example" + path, {
        method, body, headers: { Authorization: "Bearer " + token }
      }), shared)
    for (const [method, path] of ROUTES) {
      expect([method, path, (await as(method, path)).status])
        .toEqual([method, path, 403])
    }
    const sealed = await as("POST", "/api/v1/inbox", JSON.stringify({ body: SEALED }))
    expect(sealed.status).toBe(403)
    const command = await as("POST", "/api/v1/inbox", JSON.stringify({ body: WIDGET }))
    expect(command.status).toBe(201)
  })
})
