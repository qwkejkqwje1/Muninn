import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { describe, expect, it, } from "vitest"
import worker from "./index.js"

// 1.0.15 (аудит H3, решение владельца): админ-операции и cleanup
// зеркала — только главный ключ. Full-токен доверенного устройства
// сохраняет синхронизацию, publish/rekey, inbox, link-preview,
// самообновление токена и удаление самого себя (выход с устройства).
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const MASTER = "m".repeat(48)
const DEVICE = "11111111-1111-4111-8111-111111111111"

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


describe("1.0.30: курсор inbox", () => {
  it("вторая страница доступна курсором без дублей", async () => {
    const h = harness()
    const now = Date.now()
    for (let i = 0; i < 3; i++)
      h.sql.prepare(
        "INSERT INTO inbox_items (id, kind, title, body, folder, tags, created_at) VALUES (?, 'note', '', ?, '', '[]', ?)"
      ).run("id-" + i, "x".repeat(10), now + i)
    const first = await (await h.call(
      "/api/v1/inbox?afterCreated=" + now + "&afterId=id-0")).json()
    expect(first.items.map(i => i.id)).toEqual(["id-1", "id-2"])
    expect(first.nextCursor.afterId).toBe("id-2")
  })
})
