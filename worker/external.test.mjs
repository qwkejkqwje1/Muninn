import { beforeEach, describe, expect, it } from "vitest"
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
let snapshots, grants, journal, chunks

function db() {
  return {
    prepare(sql) {
      const exec = args => ({
        async first() {
          if (sql.includes("FROM public_snapshots WHERE id")) {
            return snapshots.get(args[0]) ?? null
          }
          if (sql.includes("FROM ai_grants") &&
              sql.includes("token_hash")) {
            return [...grants.values()]
              .find(row => row.token_hash === args[0]) ?? null
          }
          return null
        },
        async all() {
          if (sql.includes("FROM external_payload_chunks")) {
            return { results: [...chunks.entries()]
              .filter(([key]) => key.startsWith(args[0] + ":" + args[1] + ":"))
              .sort(([a], [b]) =>
                Number(a.split(":").at(-1)) - Number(b.split(":").at(-1)))
              .map(([, chunk]) => ({ chunk })) }
          }
          if (sql.includes("FROM public_snapshots")) {
            return { results: [...snapshots.values()].map(row => ({
              id: row.id, created_at: row.created_at,
              expires_at: row.expires_at,
              bytes: Math.max(row.payload_len ?? 0, row.payload.length)
            })) }
          }
          if (sql.includes("FROM ai_journal")) {
            return { results: [...journal].reverse() }
          }
          if (sql.includes("FROM ai_grants")) {
            return { results: [...grants.values()] }
          }
          return { results: [] }
        },
        async run() {
          if (sql.startsWith("DELETE FROM public_snapshots WHERE expires_at")) {
            let changes = 0
            for (const [id, row] of snapshots) {
              if (row.expires_at <= args[0]) { snapshots.delete(id); changes++ }
            }
            return { meta: { changes } }
          }
          if (sql.startsWith("DELETE FROM ai_grants WHERE expires_at")) {
            let changes = 0
            for (const [id, row] of grants) {
              if (row.expires_at <= args[0]) { grants.delete(id); changes++ }
            }
            return { meta: { changes } }
          }
          if (sql.startsWith("INSERT INTO external_payload_chunks")) {
            const [kind, owner_id, idx, chunk] = args
            // Как настоящая D1: строка больше 2 МБ не помещается.
            if (chunk.length > 2_000_000) {
              throw new Error("string or blob too big")
            }
            chunks.set(kind + ":" + owner_id + ":" + idx, chunk)
            return { meta: { changes: 1 } }
          }
          if (sql.startsWith("DELETE FROM external_payload_chunks")) {
            let changes = 0
            for (const key of [...chunks.keys()]) {
              const [kind, owner] = key.split(":")
              const expired = kind === "public"
                ? snapshots.get(owner)?.expires_at <= args[0]
                : grants.get(owner)?.expires_at <= args[0]
              if (sql.includes("owner_id IN") ? expired
                  : kind === args[0] && owner === args[1]) {
                chunks.delete(key); changes++
              }
            }
            return { meta: { changes } }
          }
          if (sql.startsWith("INSERT INTO public_snapshots")) {
            const [id, payload_len, created_at, expires_at, max] = args
            if (snapshots.has(id) || snapshots.size >= max) {
              return { meta: { changes: 0 } }
            }
            snapshots.set(id, {
              id, payload: "", payload_len, created_at, expires_at
            })
            return { meta: { changes: 1 } }
          }
          if (sql.startsWith("DELETE FROM public_snapshots WHERE id")) {
            return { meta: { changes: snapshots.delete(args[0]) ? 1 : 0 } }
          }
          if (sql.startsWith("INSERT INTO ai_grants")) {
            const [id, token_hash, payload_len, note_count,
              created_at, expires_at, max] = args
            if (grants.has(id) || grants.size >= max ||
                [...grants.values()].some(row => row.token_hash === token_hash)) {
              return { meta: { changes: 0 } }
            }
            grants.set(id, {
              id, token_hash, payload: "", payload_len, note_count,
              created_at, expires_at, last_read_at: null
            })
            return { meta: { changes: 1 } }
          }
          if (sql.startsWith("DELETE FROM ai_grants WHERE id")) {
            return { meta: { changes: grants.delete(args[0]) ? 1 : 0 } }
          }
          if (sql.startsWith("UPDATE ai_grants SET last_read_at")) {
            const row = grants.get(args[1])
            if (row) row.last_read_at = args[0]
            return { meta: { changes: row ? 1 : 0 } }
          }
          if (sql.startsWith("INSERT INTO ai_journal")) {
            journal.push({ grant_id: args[0], event: args[1], at: args[2] })
            return { meta: { changes: 1 } }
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
      ...(token ? { Authorization: "Bearer " + token } : {}),
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.7"
    }
  }),
  env()
)

const payload = "A".repeat(120)
const snapshotId = "AbCdEfGhIjKlMnOpQrStUv"
const future = () => Date.now() + 7 * 24 * 60 * 60 * 1000

beforeEach(() => {
  snapshots = new Map()
  grants = new Map()
  journal = []
  chunks = new Map()
})

describe("1.0 публичные снимки", () => {
  it("создание только полным доступом, чтение без ключа, отзыв мгновенный", async () => {
    const denied = await call("/api/v1/public", {
      method: "POST",
      body: JSON.stringify({ id: snapshotId, payload, expiresAt: future() })
    }, null)
    expect(denied.status).toBe(401)

    const created = await call("/api/v1/public", {
      method: "POST",
      body: JSON.stringify({ id: snapshotId, payload, expiresAt: future() })
    })
    expect(created.status).toBe(201)

    const read = await call("/api/v1/public/" + snapshotId, {}, null)
    expect(read.status).toBe(200)
    expect((await read.json()).payload).toBe(payload)

    const list = await call("/api/v1/public")
    expect((await list.json()).snapshots).toHaveLength(1)

    const revoked = await call("/api/v1/public/" + snapshotId,
      { method: "DELETE" })
    expect((await revoked.json()).deleted).toBe(1)
    const after = await call("/api/v1/public/" + snapshotId, {}, null)
    expect(after.status).toBe(404)
    expect((await after.json()).code).toBe("SNAPSHOT_NOT_FOUND")
  })

  it("истёкший снимок не отдаётся и удаляется", async () => {
    snapshots.set(snapshotId, {
      id: snapshotId, payload,
      created_at: Date.now() - 1000, expires_at: Date.now() - 1
    })
    const read = await call("/api/v1/public/" + snapshotId, {}, null)
    expect(read.status).toBe(404)
    expect(snapshots.size).toBe(0)
  })

  it("открытый текст и битый payload не принимаются", async () => {
    const bad = await call("/api/v1/public", {
      method: "POST",
      body: JSON.stringify({
        id: snapshotId, payload: "секретный текст заметки",
        expiresAt: future()
      })
    })
    expect(bad.status).toBe(400)
    expect(snapshots.size).toBe(0)
  })

  it("payload больше 2 МБ режется на куски и собирается обратно", async () => {
    const big = "B".repeat(3_500_000)
    const created = await call("/api/v1/public", {
      method: "POST",
      body: JSON.stringify({
        id: snapshotId, payload: big, expiresAt: future()
      })
    })
    expect(created.status).toBe(201)
    // Ни одна строка не превышает предел D1.
    expect(chunks.size).toBe(3)
    for (const chunk of chunks.values()) {
      expect(chunk.length).toBeLessThanOrEqual(2_000_000)
    }
    const read = await call("/api/v1/public/" + snapshotId, {}, null)
    expect(read.status).toBe(200)
    expect((await read.json()).payload).toBe(big)
    const list = await call("/api/v1/public")
    expect((await list.json()).snapshots[0].bytes).toBe(big.length)
    await call("/api/v1/public/" + snapshotId, { method: "DELETE" })
    expect(chunks.size).toBe(0)
  })
})

describe("1.0 AI-доступ scoped-ключом", () => {
  const grantId = "33333333-3333-4333-8333-333333333333"
  const aiToken = "mai_" + "A".repeat(43)

  async function hash(text) {
    const digest = new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new TextEncoder().encode(text)))
    return Array.from(digest)
      .map(b => b.toString(16).padStart(2, "0")).join("")
  }

  it("выдача, чтение по токену, журнал, отзыв", async () => {
    const created = await call("/api/v1/ai/grants", {
      method: "POST",
      body: JSON.stringify({
        id: grantId, tokenHash: await hash(aiToken), payload,
        noteCount: 3, expiresAt: future()
      })
    })
    expect(created.status).toBe(201)
    // Сервер хранит только хэш токена, не сам токен.
    expect(grants.get(grantId).token_hash).not.toContain(aiToken)

    const noToken = await call("/api/v1/ai/package", {}, null)
    expect(noToken.status).toBe(401)
    const wrong = await call("/api/v1/ai/package", {},
      "mai_" + "B".repeat(43))
    expect(wrong.status).toBe(401)
    // Главный ключ пакет не читает: только токен выдачи.
    const master = await call("/api/v1/ai/package")
    expect(master.status).toBe(401)

    const read = await call("/api/v1/ai/package", {}, aiToken)
    expect(read.status).toBe(200)
    const body = await read.json()
    expect(body.payload).toBe(payload)
    expect(body.noteCount).toBe(3)

    const list = await call("/api/v1/ai/grants")
    const listed = await list.json()
    expect(listed.grants).toHaveLength(1)
    expect(listed.grants[0].lastReadAt).toBeGreaterThan(0)
    expect(listed.journal.map(row => row.event)).toEqual(["read", "issued"])

    const revoked = await call("/api/v1/ai/grants/" + grantId,
      { method: "DELETE" })
    expect((await revoked.json()).deleted).toBe(1)
    const after = await call("/api/v1/ai/package", {}, aiToken)
    expect(after.status).toBe(401)
    expect(journal.map(row => row.event))
      .toEqual(["issued", "read", "revoked"])
  })

  it("миграция 0010 аддитивная и без открытого текста", () => {
    const sql = readFileSync(
      new URL("../migrations/0010_external.sql", import.meta.url), "utf8")
      .split("\n").filter(line => !line.trim().startsWith("--")).join("\n")
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public_snapshots")
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ai_grants")
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS ai_journal")
    expect(sql).not.toMatch(/DROP|ALTER/i)
    expect(sql).not.toMatch(/title|body|scope|label/i)
  })
})
