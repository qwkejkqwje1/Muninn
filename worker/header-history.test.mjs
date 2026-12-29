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



function harness() {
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
    put: async (k, v) => void kv.set(k, v),
    get: async k => kv.has(k) ? new Uint8Array(kv.get(k)).slice().buffer : null,
    delete: async k => void kv.delete(k)
  }
  const token = "t".repeat(48)
  const env = { DB, VAULT, MUNINN_ACCESS_TOKEN: token }
  const call = (path, init = {}) => worker.fetch(
    new Request("https://x" + path, {
      ...init,
      headers: { Authorization: "Bearer " + token, ...init.headers }
    }), env, {})
  const put = async (id, kind, body) => {
    const headers = { "X-Muninn-Kind": kind }
    let payload = body
    if (kind === "header") {
      payload = typeof body === "string" && body.length < 1000 &&
        !body.startsWith("{") ? H(body) : body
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
  const post = (path, body) => call(path, {
    method: "POST",
    body: JSON.stringify(body && typeof body.header === "string" &&
      !body.header.startsWith("{") ? { ...body, header: H(body.header) } : body)
  })
  const header = async () => markerOf(await (await call("/api/v1/objects/header")).text())
  return { sql, put, post, header }
}

const DAY = 24 * 60 * 60 * 1000

it("1.0.7: 11+ мусорных записей не вытесняют заголовок моложе 30 дней", async () => {
  const { sql, put, header } = harness()
  expect((await put("header", "header", "legit")).status).toBe(201)
  // Атакующий с полным токеном пишет мусор; записи истории
  // состариваем на 25 часов, чтобы лимит частоты не мешал
  // проверять именно удержание (записи остаются моложе 30 дней).
  for (let i = 0; i < 15; i++) {
    expect((await put("header", "header", "garbage-" + i)).status).toBe(201)
    sql.prepare("UPDATE header_history SET created_at = created_at - ?")
      .run(25 * 60 * 60 * 1000)
    sql.prepare("UPDATE header_change_log SET created_at = created_at - ?")
      .run(25 * 60 * 60 * 1000)
  }
  const rows = sql.prepare(
    "SELECT header FROM header_history ORDER BY id").all()
  expect(rows.length).toBeGreaterThan(10)
  expect(rows.map(r => markerOf(r.header))).toContain("legit")
  expect(await header()).toBe("garbage-14")
})

it("1.0.7: лимит частоты отклоняет 11-ю смену заголовка за сутки", async () => {
  const { sql, put, header } = harness()
  expect((await put("header", "header", "h0")).status).toBe(201)
  for (let i = 1; i <= 10; i++) {
    expect((await put("header", "header", "h" + i)).status).toBe(201)
  }
  const blocked = await put("header", "header", "h11")
  expect(blocked.status).toBe(429)
  expect((await blocked.json()).code).toBe("HEADER_RATE_LIMITED")
  expect(await header()).toBe("h10")
  // Повтор тех же байтов лимит не двигает и не блокируется.
  expect((await put("header", "header", "h10")).status).toBe(201)
  // Сутки прошли — смена снова разрешена.
  sql.prepare("UPDATE header_history SET created_at = created_at - ?")
    .run(DAY + 1000)
  sql.prepare("UPDATE header_change_log SET created_at = created_at - ?")
    .run(DAY + 1000)
  expect((await put("header", "header", "h11")).status).toBe(201)
  expect(await header()).toBe("h11")
})

it("1.0.7: oversize-мусор считается в лимит маркерами", async () => {
  const { put, header } = harness()
  expect((await put("header", "header", "legit")).status).toBe(201)
  for (let i = 0; i < 10; i++) {
    const big = H("x".repeat(20000) + i)
    expect((await put("header", "header", big)).status).toBe(201)
  }
  expect((await put("header", "header", H("y".repeat(20000)))).status)
    .toBe(429)
  expect((await header()).length).toBeGreaterThan(16384)
})

it("1.0.7: при исчерпанном лимите обычный rekey блокируется, rekey+revoke проходит", async () => {
  const { sql, put, post, header } = harness()
  const m1 = crypto.randomUUID(), m2 = crypto.randomUUID()
  const m3 = crypto.randomUUID()
  expect((await put("header", "header", "h0")).status).toBe(201)
  await put(m1, "manifest", "a")
  await put(m2, "manifest", "b")
  await put(m3, "manifest", "c")
  await post("/api/v1/publish", {
    expectedManifestId: null, manifestId: m1, generation: 1
  })
  for (let i = 1; i <= 10; i++) {
    expect((await put("header", "header", "h" + i)).status).toBe(201)
  }
  const plain = await post("/api/v1/rekey", {
    expectedManifestId: m1, manifestId: m2, generation: 2, header: "rk"
  })
  expect(plain.status).toBe(429)
  expect((await plain.json()).code).toBe("HEADER_RATE_LIMITED")
  expect(await header()).toBe("h10")
  // Критичный путь восстановления: ротация с отзывом не блокируется.
  const now = Date.now()
  sql.prepare("INSERT INTO devices (id, name, created, last_seen) " +
    "VALUES ('dev1', 'phone', ?, ?)").run(now, now)
  sql.prepare("INSERT INTO device_tokens " +
    "(token_hash, device_id, scope, created_at, last_used, expires_at) " +
    "VALUES ('h1', 'dev1', 'full', ?, ?, ?)").run(now, now, now + 1e9)
  const revoked = await post("/api/v1/rekey", {
    expectedManifestId: m1, manifestId: m2, generation: 2,
    header: "rk", revokeAccess: true
  })
  expect(revoked.status).toBe(200)
  expect(await header()).toBe("rk")
  expect(sql.prepare("SELECT COUNT(*) AS n FROM device_tokens").get().n)
    .toBe(0)
})

it("без таблиц истории и счётчика лимит молча пропускается", async () => {
  const { sql, put, header } = harness()
  sql.exec("DROP TABLE header_history")
  sql.exec("DROP TABLE header_change_log")
  expect((await put("header", "header", "h0")).status).toBe(201)
  for (let i = 1; i <= 12; i++) {
    expect((await put("header", "header", "h" + i)).status).toBe(201)
  }
  expect(await header()).toBe("h12")
})

it("1.0.9: параллельные перезаписи заголовка не обходят лимит", async () => {
  const { sql, put, post, header } = harness()
  const m1 = crypto.randomUUID()
  expect((await put("header", "header", "legit")).status).toBe(201)
  await put(m1, "manifest", "a")
  await post("/api/v1/publish", {
    expectedManifestId: null, manifestId: m1, generation: 1
  })
  // Аудит 1.0.7: 40 параллельных запросов проходили все — читали
  // один предыдущий заголовок, дедуп истории считал одну смену.
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      put("header", "header", "garbage-" + i)))
  const ok = results.filter(r => r.status === 201).length
  expect(ok).toBeLessThanOrEqual(10)
  expect(results.every(r => [201, 409, 429].includes(r.status))).toBe(true)
  // Счётчик равен числу успешных смен, а не одной дедуплицированной.
  expect(sql.prepare(
    "SELECT COUNT(*) AS n FROM header_change_log").get().n).toBe(ok)
  expect(await header()).toMatch(/^garbage-\d+$/)
})

it("1.0.9: rekey с чужим хэшем заголовка отклоняется, с верным проходит", async () => {
  const { put, post, header } = harness()
  const m1 = crypto.randomUUID(), m2 = crypto.randomUUID()
  const m3 = crypto.randomUUID()
  expect((await put("header", "header", "old-pass")).status).toBe(201)
  await put(m1, "manifest", "a")
  await put(m2, "manifest", "b")
  await put(m3, "manifest", "c")
  await post("/api/v1/publish", {
    expectedManifestId: null, manifestId: m1, generation: 1
  })
  // Пароль сменили на другом устройстве: manifest/generation те же.
  expect((await put("header", "header", "new-pass")).status).toBe(201)
  const digest = async text => [...new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(text)))]
    .map(b => b.toString(16).padStart(2, "0")).join("")
  // Устаревшее устройство ротирует ключ со старым хэшем — отказ.
  const stale = await post("/api/v1/rekey", {
    expectedManifestId: m1, manifestId: m2, generation: 2,
    header: "rotated", expectedHeaderSha256: await digest(H("old-pass"))
  })
  expect(stale.status).toBe(409)
  expect(await header()).toBe("new-pass")
  const ok = await post("/api/v1/rekey", {
    expectedManifestId: m1, manifestId: m3, generation: 2,
    header: "rotated", expectedHeaderSha256: await digest(H("new-pass"))
  })
  expect(ok.status).toBe(200)
  expect(await header()).toBe("rotated")
})
