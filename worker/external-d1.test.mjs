// Тесты внешнего контура на настоящем D1 (Miniflare/workerd), а не на
// подделке базы: миграции применяются настоящим SQL, payload 4 и 8 млн
// символов проходит через настоящий воркер и настоящую базу.
//
// Честное ограничение: локальный D1 в Miniflare НЕ форсит предел
// строки 2 000 000 байт (проверено: строка 2,1 млн пишется), в отличие
// от боевого D1. Поэтому здесь проверяется структурный инвариант,
// который этот предел соблюдает: основная строка payload пуста, а
// каждый кусок external_payload_chunks заметно меньше 2 МБ.
import { afterEach, describe, expect, it } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { Miniflare } from "miniflare"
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
const MIGRATIONS = new URL("../migrations/", import.meta.url)
let mf = null

afterEach(async () => {
  await mf?.dispose()
  mf = null
})

async function applySql(db, sql) {
  const clean = sql.replace(/--.*$/gm, "")
  for (const stmt of clean.split(";").map(s => s.trim()).filter(Boolean)) {
    await db.prepare(stmt).run()
  }
}

async function freshDb(upTo = "9999") {
  // Miniflare 5: конфигурация воркера — workers[].config с манифестом
  // модулей и биндингами env (старый modules/script/d1Databases убран).
  mf = new Miniflare({
    workers: [{
      config: {
        name: "muninn-test",
        compatibilityDate: "2026-01-01",
        manifest: {
          mainModule: "index.js",
          modules: {
            "index.js": {
              type: "esm",
              contents: "export default { fetch: () => new Response('ok') }"
            }
          }
        },
        env: { DB: { type: "d1", name: "muninn-test-db" } }
      }
    }]
  })
  const db = await mf.getD1Database("DB")
  const files = readdirSync(MIGRATIONS)
    .filter(f => f.endsWith(".sql") && f <= upTo).sort()
  for (const file of files) {
    await applySql(db, readFileSync(new URL(file, MIGRATIONS), "utf8"))
  }
  return db
}

function env(db) {
  return {
    DB: db,
    VAULT: {
      get: async () => null,
      put: async () => {},
      delete: async () => {}
    },
    NOTES_DB: "d1",
    MUNINN_ACCESS_TOKEN: TOKEN
  }
}

function call(db, path, init = {}) {
  return worker.fetch(new Request("https://muninn.test" + path, {
    ...init,
    headers: {
      Authorization: "Bearer " + TOKEN,
      "Content-Type": "application/json",
      ...(init.headers ?? {})
    }
  }), env(db), { waitUntil: () => {} })
}

const payloadOf = chars => "Ab1_-".repeat(Math.ceil(chars / 5)).slice(0, chars)
const expiry = () => Date.now() + 7 * 24 * 60 * 60 * 1000

describe("внешний контур на настоящем D1", () => {
  it("миграции 0001–0011 применяются с нуля", async () => {
    const db = await freshDb()
    const tables = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'"
    ).all()
    const names = tables.results.map(r => r.name)
    expect(names).toContain("public_snapshots")
    expect(names).toContain("ai_grants")
    expect(names).toContain("external_payload_chunks")
  }, 60_000)

  it("миграция 0011 поверх схемы 0010: старая строка читается", async () => {
    const db = await freshDb("0010_external.sql")
    const id = "A".repeat(22)
    const old = payloadOf(100_000)
    await db.prepare(
      "INSERT INTO public_snapshots (id, payload, created_at, expires_at) " +
      "VALUES (?, ?, ?, ?)"
    ).bind(id, old, Date.now(), expiry()).run()
    await applySql(db, readFileSync(
      new URL("0011_external_chunks.sql", MIGRATIONS), "utf8"))
    const res = await call(db, "/api/v1/public/" + id)
    expect(res.status).toBe(200)
    expect((await res.json()).payload).toBe(old)
  }, 60_000)

  it("снимок 4 млн символов: чанки, чтение, отзыв чистит чанки", async () => {
    const db = await freshDb()
    const id = "B".repeat(22)
    const payload = payloadOf(4_000_000)
    const created = await call(db, "/api/v1/public", {
      method: "POST",
      body: JSON.stringify({ id, payload, expiresAt: expiry() })
    })
    expect(created.status).toBe(201)

    const main = await db.prepare(
      "SELECT LENGTH(payload) AS n, payload_len FROM public_snapshots " +
      "WHERE id = ?"
    ).bind(id).first()
    expect(main.n).toBe(0)
    expect(main.payload_len).toBe(4_000_000)
    const chunks = await db.prepare(
      "SELECT COUNT(*) AS n, MAX(LENGTH(chunk)) AS max_len " +
      "FROM external_payload_chunks WHERE kind='public' AND owner_id=?"
    ).bind(id).first()
    expect(chunks.n).toBe(3)
    expect(chunks.max_len).toBeLessThan(2_000_000)

    const read = await call(db, "/api/v1/public/" + id)
    expect(read.status).toBe(200)
    expect((await read.json()).payload).toBe(payload)

    const deleted = await call(db, "/api/v1/public/" + id,
      { method: "DELETE" })
    expect(deleted.status).toBe(200)
    const left = await db.prepare(
      "SELECT COUNT(*) AS n FROM external_payload_chunks " +
      "WHERE owner_id=?"
    ).bind(id).first()
    expect(left.n).toBe(0)
    expect((await call(db, "/api/v1/public/" + id)).status).toBe(404)
  }, 60_000)

  it("AI-пакет 8 млн символов: чанки, чтение по токену, отзыв", async () => {
    const db = await freshDb()
    const id = "11111111-2222-4333-8444-555555555555"
    const aiToken = "mai_" + "t".repeat(43)
    const hash = [...new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(aiToken)))]
      .map(b => b.toString(16).padStart(2, "0")).join("")
    const payload = payloadOf(8_000_000)
    const created = await call(db, "/api/v1/ai/grants", {
      method: "POST",
      body: JSON.stringify({
        id, tokenHash: hash, payload, noteCount: 10, expiresAt: expiry()
      })
    })
    expect(created.status).toBe(201)

    const chunks = await db.prepare(
      "SELECT COUNT(*) AS n, MAX(LENGTH(chunk)) AS max_len " +
      "FROM external_payload_chunks WHERE kind='ai' AND owner_id=?"
    ).bind(id).first()
    expect(chunks.n).toBe(6)
    expect(chunks.max_len).toBeLessThan(2_000_000)
    const main = await db.prepare(
      "SELECT LENGTH(payload) AS n, payload_len FROM ai_grants WHERE id=?"
    ).bind(id).first()
    expect(main.n).toBe(0)
    expect(main.payload_len).toBe(8_000_000)

    const read = await call(db, "/api/v1/ai/package", {
      headers: { Authorization: "Bearer " + aiToken }
    })
    expect(read.status).toBe(200)
    expect((await read.json()).payload).toBe(payload)

    const deleted = await call(db, "/api/v1/ai/grants/" + id,
      { method: "DELETE" })
    expect(deleted.status).toBe(200)
    const left = await db.prepare(
      "SELECT COUNT(*) AS n FROM external_payload_chunks " +
      "WHERE owner_id=?"
    ).bind(id).first()
    expect(left.n).toBe(0)
  }, 60_000)
})
