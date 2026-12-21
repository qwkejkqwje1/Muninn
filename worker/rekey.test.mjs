import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { expect, it } from "vitest"
import worker from "./index.js"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

it("rekey меняет манифест и заголовок вместе или не меняет ничего", async () => {
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort()) sql.exec(readFileSync("migrations/" + f, "utf8"))
  const DB = { prepare(q) {
    let args = []
    const s = {
      bind: (...a) => (args = a, s),
      first: async () => sql.prepare(q).get(...args) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...args).changes) } })
    }
    return s
  } }
  const kv = new Map()
  const VAULT = {
    put: async (k, v) => void kv.set(k, v),
    get: async k => kv.has(k) ? new Uint8Array(kv.get(k)).slice().buffer : null,
    delete: async k => void kv.delete(k)
  }
  const token = "t".repeat(48)
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: token }
  const call = (path, init = {}) => worker.fetch(new Request("https://x" + path, {
    ...init, headers: { Authorization: "Bearer " + token, ...init.headers }
  }), env, {})
  const put = (id, kind, body) => call("/api/v1/objects/" + id, { method: "PUT", body, headers: { "X-Muninn-Kind": kind } })
  const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body) })
  const header = async () => (await call("/api/v1/objects/header")).text()
  const m1 = crypto.randomUUID(), m2 = crypto.randomUUID()

  expect((await put("header", "header", "old")).status).toBe(201)
  await put(m1, "manifest", "a")
  await put(m2, "manifest", "b")
  await post("/api/v1/publish", { expectedManifestId: null, manifestId: m1, generation: 1 })

  const stale = await post("/api/v1/rekey", { expectedManifestId: m2, manifestId: m2, generation: 2, header: "new" })
  expect(stale.status).toBe(409)
  expect(await header()).toBe("old")

  const ok = await post("/api/v1/rekey", { expectedManifestId: m1, manifestId: m2, generation: 2, header: "new" })
  expect(ok.status).toBe(200)
  expect(await header()).toBe("new")

  await put("header", "header", "password-changed")
  expect(await header()).toBe("password-changed")
})

it("исчерпанный лимит отдаётся понятным кодом", async () => {
  const token = "t".repeat(48)
  const DB = { prepare() { throw new Error("D1 free tier daily row read limit exceeded") } }
  const res = await worker.fetch(new Request("https://x/api/v1/head2", {
    headers: { Authorization: "Bearer " + token }
  }), { DB, MUNINN_ACCESS_TOKEN: token }, {})
  expect(res.status).toBe(503)
  expect((await res.json()).code).toBe("QUOTA_EXCEEDED")
})
