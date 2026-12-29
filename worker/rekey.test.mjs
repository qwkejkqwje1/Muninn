import { readdirSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { timingSafeEqual } from "node:crypto"
import { expect, it } from "vitest"
import worker from "./index.js"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
crypto.subtle.timingSafeEqual ??= (a, b) => timingSafeEqual(a, b)

const H = marker => JSON.stringify({ format: "muninn-v1",
  vaultId: "11111111-1111-4111-8111-111111111111",
  passwordBox: { iv: "AAAAAAAAAAAAAAAA", cipher: String(marker) },
  recoveryBox: { iv: "AAAAAAAAAAAAAAAA", cipher: "x" },
  dataBox: { iv: "AAAAAAAAAAAAAAAA", cipher: "x" } })
const markerOf = text => { try { return JSON.parse(text).passwordBox.cipher }
  catch { return text } }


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
  const put = async (id, kind, body) => {
    const headers = { "X-Muninn-Kind": kind }
    let payload = body
    if (kind === "header") {
      payload = typeof body === "string" && !body.startsWith("{") ? H(body) : body
      const curRes = await call("/api/v1/objects/header")
      const cur = curRes.status === 200 ? await curRes.text() : ""
      if (cur) headers["X-Muninn-Expected-Header-Sha256"] =
        [...new Uint8Array(await crypto.subtle.digest(
          "SHA-256", new TextEncoder().encode(cur)))]
          .map(b => b.toString(16).padStart(2, "0")).join("")
    }
    const res = await call("/api/v1/objects/" + id,
      { method: "PUT", body: payload, headers })
    return res
  }
  const post = (path, body) => call(path, { method: "POST",
    body: JSON.stringify(body && typeof body.header === "string" &&
      !body.header.startsWith("{") ? { ...body, header: H(body.header) } : body) })
  const header = async () => markerOf(await (await call("/api/v1/objects/header")).text())
  const m1 = crypto.randomUUID(), m2 = crypto.randomUUID()

  expect((await put("header", "header", "old")).status).toBe(201)
  await put(m1, "manifest", "a")
  await put(m2, "manifest", "b")
  await post("/api/v1/publish", { expectedManifestId: null, manifestId: m1, generation: 1 })

  // 1.0.6: откат и повтор generation отклоняются даже при верном
  // expectedManifestId — синхронизация не должна ломаться откатом.
  const rollback = await post("/api/v1/publish", {
    expectedManifestId: m1, manifestId: m2, generation: 1
  })
  expect(rollback.status).toBe(409)
  const rollbackRekey = await post("/api/v1/rekey", {
    expectedManifestId: m1, manifestId: m2, generation: 1, header: "new"
  })
  expect(rollbackRekey.status).toBe(409)
  expect(await header()).toBe("old")

  const stale = await post("/api/v1/rekey", { expectedManifestId: m2, manifestId: m2, generation: 2, header: "new" })
  expect(stale.status).toBe(409)
  expect(await header()).toBe("old")

  const ok = await post("/api/v1/rekey", { expectedManifestId: m1, manifestId: m2, generation: 2, header: "new" })
  expect(ok.status).toBe(200)
  expect(await header()).toBe("new")

  await put("header", "header", "password-changed")
  expect(await header()).toBe("password-changed")

  // 1.0.6: предыдущие заголовки сохранены в историю и обратимы.
  const history = sql.prepare(
    "SELECT header, source FROM header_history ORDER BY id").all()
  expect(history).toEqual([
    { header: H("old"), source: "rekey" },
    { header: H("new"), source: "put" }
  ])

  // 1.0.6: CAS — чужой ожидаемый хэш отклоняется, верный проходит.
  const digest = async text => [...new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(text)))]
    .map(b => b.toString(16).padStart(2, "0")).join("")
  const casPut = expected => call("/api/v1/objects/header", {
    method: "PUT", body: H("cas-header"),
    headers: {
      "X-Muninn-Kind": "header",
      "X-Muninn-Expected-Header-Sha256": expected
    }
  })
  expect((await casPut(await digest("something-else"))).status).toBe(409)
  expect(await header()).toBe("password-changed")
  expect((await casPut("none")).status).toBe(409)
  expect((await casPut(await digest(H("password-changed")))).status).toBe(201)
  expect(await header()).toBe("cas-header")

  // Ротация без флага токены не трогает, с revokeAccess — отзывает
  // все устройства и виджет вместе со старым ключом.
  const now = Date.now()
  sql.prepare("INSERT INTO devices (id, name, created, last_seen) " +
    "VALUES ('dev1', 'phone', ?, ?)").run(now, now)
  sql.prepare("INSERT INTO device_tokens " +
    "(token_hash, device_id, scope, created_at, last_used, expires_at) " +
    "VALUES ('h1', 'dev1', 'full', ?, ?, ?)").run(now, now, now + 1e9)
  sql.prepare("INSERT INTO widget_tokens " +
    "(token_hash, created_at, last_used, expires_at) " +
    "VALUES ('h2', ?, ?, ?)").run(now, now, now + 1e9)
  // 1.0.6: внешний контур — публичный снимок, AI-доступ и чанки.
  sql.prepare("INSERT INTO public_snapshots " +
    "(id, payload, created_at, expires_at) VALUES ('pub1', '', ?, ?)")
    .run(now, now + 1e9)
  sql.prepare("INSERT INTO ai_grants " +
    "(id, token_hash, payload, note_count, created_at, expires_at) " +
    "VALUES ('ai1', 'th1', '', 1, ?, ?)").run(now, now + 1e9)
  sql.prepare("INSERT INTO external_payload_chunks " +
    "(kind, owner_id, idx, chunk) VALUES ('public', 'pub1', 0, 'x')").run()
  sql.prepare("INSERT INTO external_payload_chunks " +
    "(kind, owner_id, idx, chunk) VALUES ('ai', 'ai1', 0, 'y')").run()
  const m3 = crypto.randomUUID()
  await put(m3, "manifest", "c")
  const keep = await post("/api/v1/rekey", {
    expectedManifestId: m2, manifestId: m3, generation: 3, header: "h3"
  })
  expect(keep.status).toBe(200)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM device_tokens").get().n)
    .toBe(1)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM public_snapshots").get().n)
    .toBe(1)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM ai_grants").get().n)
    .toBe(1)
  const m4 = crypto.randomUUID()
  await put(m4, "manifest", "d")
  const revoked = await post("/api/v1/rekey", {
    expectedManifestId: m3, manifestId: m4, generation: 4,
    header: "h4", revokeAccess: true
  })
  expect(revoked.status).toBe(200)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM device_tokens").get().n)
    .toBe(0)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM widget_tokens").get().n)
    .toBe(0)
  // 1.0.6: revokeAccess отзывает и внешний контур целиком.
  expect(sql.prepare("SELECT COUNT(*) AS n FROM public_snapshots").get().n)
    .toBe(0)
  expect(sql.prepare("SELECT COUNT(*) AS n FROM ai_grants").get().n)
    .toBe(0)
  expect(sql.prepare(
    "SELECT COUNT(*) AS n FROM external_payload_chunks").get().n)
    .toBe(0)

  // 1.0.7: история моложе 30 дней не обрезается до 10 (раньше
  // keep=10 вытеснялся мусорными записями), а смена заголовка
  // ограничена 10 разами в сутки. Записи состариваем на сутки
  // между сменами, чтобы лимит не мешал проверке удержания.
  const before = sql.prepare(
    "SELECT COUNT(*) AS n FROM header_history").get().n
  for (let i = 0; i < 12; i++) {
    expect((await put("header", "header", "h" + i)).status).toBe(201)
    sql.prepare("UPDATE header_history SET created_at = created_at - ?")
      .run(25 * 60 * 60 * 1000)
    sql.prepare("UPDATE header_change_log SET created_at = created_at - ?")
      .run(25 * 60 * 60 * 1000)
  }
  const after = sql.prepare(
    "SELECT COUNT(*) AS n FROM header_history").get().n
  expect(after).toBe(before + 12)
  // Повтор тех же байтов историю не забивает.
  await put("header", "header", "h11")
  expect(sql.prepare(
    "SELECT COUNT(*) AS n FROM header_history").get().n).toBe(after)

  // Без таблицы 0012 перезапись заголовка не ломается.
  sql.exec("DROP TABLE header_history")
  expect((await put("header", "header", "after-drop")).status).toBe(201)
  expect(await header()).toBe("after-drop")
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
