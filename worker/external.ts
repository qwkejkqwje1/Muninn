// 1.0 внешний контур: публичные снимки заметок и AI-доступ
// scoped-ключом. Сервер хранит только шифротекст: ключ снимка живёт
// во фрагменте ссылки, ключ AI-пакета сервер не видит вовсе, токен
// доступа AI лежит только SHA-256-хэшем. Область AI-выдачи, подпись
// и заголовки заметок на сервер не передаются.

import { bearer, sha256Hex } from "./access.js"
import type { Env } from "./env.js"

const PUBLIC_ID = /^[A-Za-z0-9_-]{22}$/
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE64URL = /^[A-Za-z0-9_-]+$/
const TOKEN_HASH = /^[0-9a-f]{64}$/

// Потолки payload (base64url-символы): снимок ~3 МБ бинарно — текст и
// несколько картинок; AI-пакет ~6 МБ — папка/тег целиком текстом.
// Одна строка D1 вмещает 2 000 000 байт, поэтому payload режется на
// куски external_payload_chunks (миграция 0011), а в основной строке
// лежат пустой payload и payload_len. Старые строки 1.0.0 с payload
// целиком читаются как раньше.
export const PUBLIC_MAX_PAYLOAD = 4_000_000
export const AI_MAX_PAYLOAD = 8_000_000
const PAYLOAD_CHUNK_CHARS = 1_500_000
const MAX_TTL_MS = 365 * 24 * 60 * 60 * 1000
const MAX_SNAPSHOTS = 200
const MAX_GRANTS = 50

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin"
    }
  })
}

function failure(status: number, code: string, message: string): Response {
  return json({ ok: false, code, message }, status)
}

function validPayload(value: unknown, max: number): value is string {
  return typeof value === "string" &&
    value.length >= 40 && value.length <= max && BASE64URL.test(value)
}

function validExpiry(value: unknown, now: number): value is number {
  return Number.isSafeInteger(value) &&
    (value as number) > now && (value as number) <= now + MAX_TTL_MS
}

async function bodyJson(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const raw = await request.text()
    if (raw.length > AI_MAX_PAYLOAD + 4096) return null
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

async function dropExpired(env: Env, now: number): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM external_payload_chunks WHERE kind = 'public' " +
    "AND owner_id IN (SELECT id FROM public_snapshots " +
    "WHERE expires_at <= ?)"
  ).bind(now).run().catch(() => {})
  await env.DB.prepare(
    "DELETE FROM external_payload_chunks WHERE kind = 'ai' " +
    "AND owner_id IN (SELECT id FROM ai_grants WHERE expires_at <= ?)"
  ).bind(now).run().catch(() => {})
  await env.DB.prepare(
    "DELETE FROM public_snapshots WHERE expires_at <= ?"
  ).bind(now).run().catch(() => {})
  await env.DB.prepare(
    "DELETE FROM ai_grants WHERE expires_at <= ?"
  ).bind(now).run().catch(() => {})
}

async function storePayloadChunks(
  env: Env, kind: "public" | "ai", id: string, payload: string
): Promise<void> {
  for (let at = 0, idx = 0; at < payload.length;
       at += PAYLOAD_CHUNK_CHARS, idx++) {
    await env.DB.prepare(
      "INSERT INTO external_payload_chunks (kind, owner_id, idx, chunk) " +
      "VALUES (?, ?, ?, ?)"
    ).bind(kind, id, idx,
      payload.slice(at, at + PAYLOAD_CHUNK_CHARS)).run()
  }
}

async function loadPayload(
  env: Env, kind: "public" | "ai", id: string, legacy: string
): Promise<string | null> {
  if (legacy) return legacy
  const { results } = await env.DB.prepare(
    "SELECT chunk FROM external_payload_chunks " +
    "WHERE kind = ? AND owner_id = ? ORDER BY idx"
  ).bind(kind, id).all<{ chunk: string }>()
  if (!results?.length) return null
  return results.map(row => row.chunk).join("")
}

async function dropPayloadChunks(
  env: Env, kind: "public" | "ai", id: string
): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM external_payload_chunks WHERE kind = ? AND owner_id = ?"
  ).bind(kind, id).run().catch(() => {})
}

// --- Публичные снимки ---

export async function createPublicSnapshot(
  request: Request, env: Env, now: number = Date.now()
): Promise<Response> {
  const body = await bodyJson(request)
  if (!body || typeof body.id !== "string" || !PUBLIC_ID.test(body.id) ||
      !validPayload(body.payload, PUBLIC_MAX_PAYLOAD) ||
      !validExpiry(body.expiresAt, now)) {
    return failure(400, "INVALID_SNAPSHOT", "Некорректный снимок.")
  }
  await dropExpired(env, now)
  // Лимит и вставка одним SQL: параллельные запросы предел не обойдут.
  let inserted: { meta?: { changes?: number } } | null
  try {
    inserted = await env.DB.prepare(
      "INSERT INTO public_snapshots " +
      "(id, payload, payload_len, created_at, expires_at) " +
      "SELECT ?, '', ?, ?, ? " +
      "WHERE (SELECT COUNT(*) FROM public_snapshots) < ?"
    ).bind(body.id, (body.payload as string).length, now,
      body.expiresAt, MAX_SNAPSHOTS).run()
  } catch {
    return failure(500, "SNAPSHOT_STORE_FAILED",
      "Сервер не смог сохранить снимок. Повторите позже.")
  }
  if (!inserted || !Number(inserted.meta?.changes ?? 0)) {
    return failure(409, "SNAPSHOT_CONFLICT",
      "Снимок с таким идентификатором уже есть или достигнут лимит снимков.")
  }
  try {
    await storePayloadChunks(env, "public", body.id, body.payload as string)
  } catch {
    await dropPayloadChunks(env, "public", body.id)
    await env.DB.prepare(
      "DELETE FROM public_snapshots WHERE id = ?"
    ).bind(body.id).run().catch(() => {})
    return failure(500, "SNAPSHOT_STORE_FAILED",
      "Сервер не смог сохранить снимок целиком. Повторите позже.")
  }
  return json({ ok: true, id: body.id, expiresAt: body.expiresAt }, 201)
}

export async function listPublicSnapshots(
  env: Env, now: number = Date.now()
): Promise<Response> {
  await dropExpired(env, now)
  const { results } = await env.DB.prepare(
    "SELECT id, created_at, expires_at, " +
    "MAX(payload_len, LENGTH(payload)) AS bytes " +
    "FROM public_snapshots ORDER BY created_at DESC LIMIT ?"
  ).bind(MAX_SNAPSHOTS).all<{
    id: string; created_at: number; expires_at: number; bytes: number
  }>()
  return json({
    ok: true,
    snapshots: (results ?? []).map(row => ({
      id: row.id,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      bytes: Number(row.bytes)
    }))
  })
}

export async function deletePublicSnapshot(
  env: Env, id: string
): Promise<Response> {
  if (!PUBLIC_ID.test(id)) {
    return failure(400, "INVALID_SNAPSHOT", "Некорректный идентификатор.")
  }
  const res = await env.DB.prepare(
    "DELETE FROM public_snapshots WHERE id = ?"
  ).bind(id).run()
  await dropPayloadChunks(env, "public", id)
  return json({ ok: true, deleted: Number(res.meta?.changes ?? 0) })
}

// Чтение снимка без авторизации: доступ даёт неугадываемый id (128 бит)
// плюс ключ во фрагменте ссылки, которого сервер не видит. Перебор id
// бессмыслен, лимит ниже — от злоупотребления трафиком, best-effort в
// памяти изолята, как rate-limit неудачных входов.
const READ_WINDOW_MS = 10 * 60 * 1000
const READ_MAX = 120
const readCounts = new Map<string, { count: number; resetAt: number }>()

export function publicReadAllowed(ip: string, now: number = Date.now()): boolean {
  const entry = readCounts.get(ip)
  if (!entry || entry.resetAt <= now) {
    if (readCounts.size >= 5000) {
      const oldest = readCounts.keys().next().value
      if (oldest !== undefined) readCounts.delete(oldest)
    }
    readCounts.set(ip, { count: 1, resetAt: now + READ_WINDOW_MS })
    return true
  }
  entry.count++
  return entry.count <= READ_MAX
}

export async function readPublicSnapshot(
  request: Request, env: Env, id: string, now: number = Date.now()
): Promise<Response> {
  if (!PUBLIC_ID.test(id)) {
    return failure(404, "SNAPSHOT_NOT_FOUND", "Снимок не найден или отозван.")
  }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown"
  if (!publicReadAllowed(ip, now)) {
    return failure(429, "RATE_LIMITED", "Слишком много чтений. Повторите позже.")
  }
  const row = await env.DB.prepare(
    "SELECT payload, created_at, expires_at FROM public_snapshots WHERE id = ?"
  ).bind(id).first<{ payload: string; created_at: number; expires_at: number }>()
  if (!row) {
    return failure(404, "SNAPSHOT_NOT_FOUND", "Снимок не найден или отозван.")
  }
  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(
      "DELETE FROM public_snapshots WHERE id = ?"
    ).bind(id).run().catch(() => {})
    await dropPayloadChunks(env, "public", id)
    return failure(404, "SNAPSHOT_NOT_FOUND", "Срок снимка истёк.")
  }
  const payload = await loadPayload(env, "public", id, row.payload)
  if (payload === null) {
    return failure(500, "SNAPSHOT_DAMAGED",
      "Снимок повреждён на сервере.")
  }
  return json({
    ok: true,
    payload,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at)
  })
}

// --- AI-доступ scoped-ключом ---

async function journal(env: Env, grantId: string, event: string, now: number) {
  await env.DB.prepare(
    "INSERT INTO ai_journal (grant_id, event, at) VALUES (?, ?, ?)"
  ).bind(grantId, event, now).run().catch(() => {})
  // Журнал не растёт бесконечно: последние 500 событий.
  await env.DB.prepare(
    "DELETE FROM ai_journal WHERE id NOT IN " +
    "(SELECT id FROM ai_journal ORDER BY id DESC LIMIT 500)"
  ).run().catch(() => {})
}

export async function createAiGrant(
  request: Request, env: Env, now: number = Date.now()
): Promise<Response> {
  const body = await bodyJson(request)
  if (!body || typeof body.id !== "string" || !UUID.test(body.id) ||
      typeof body.tokenHash !== "string" || !TOKEN_HASH.test(body.tokenHash) ||
      !validPayload(body.payload, AI_MAX_PAYLOAD) ||
      !Number.isSafeInteger(body.noteCount) ||
      (body.noteCount as number) < 0 || (body.noteCount as number) > 20000 ||
      !validExpiry(body.expiresAt, now)) {
    return failure(400, "INVALID_GRANT", "Некорректная выдача AI-доступа.")
  }
  await dropExpired(env, now)
  let inserted: { meta?: { changes?: number } } | null
  try {
    inserted = await env.DB.prepare(
      "INSERT INTO ai_grants " +
      "(id, token_hash, payload, payload_len, note_count, " +
      "created_at, expires_at, last_read_at) " +
      "SELECT ?, ?, '', ?, ?, ?, ?, NULL " +
      "WHERE (SELECT COUNT(*) FROM ai_grants) < ?"
    ).bind(body.id, body.tokenHash, (body.payload as string).length,
      body.noteCount, now, body.expiresAt, MAX_GRANTS).run()
  } catch {
    return failure(500, "GRANT_STORE_FAILED",
      "Сервер не смог сохранить AI-пакет. Повторите позже.")
  }
  if (!inserted || !Number(inserted.meta?.changes ?? 0)) {
    return failure(409, "GRANT_CONFLICT",
      "Выдача с таким идентификатором уже есть или достигнут лимит выдач.")
  }
  try {
    await storePayloadChunks(env, "ai", body.id, body.payload as string)
  } catch {
    await dropPayloadChunks(env, "ai", body.id)
    await env.DB.prepare(
      "DELETE FROM ai_grants WHERE id = ?"
    ).bind(body.id).run().catch(() => {})
    return failure(500, "GRANT_STORE_FAILED",
      "Сервер не смог сохранить AI-пакет целиком. Повторите позже.")
  }
  await journal(env, body.id, "issued", now)
  return json({ ok: true, id: body.id, expiresAt: body.expiresAt }, 201)
}

export async function listAiGrants(
  env: Env, now: number = Date.now()
): Promise<Response> {
  await dropExpired(env, now)
  const { results } = await env.DB.prepare(
    "SELECT id, note_count, created_at, expires_at, last_read_at " +
    "FROM ai_grants ORDER BY created_at DESC LIMIT ?"
  ).bind(MAX_GRANTS).all<{
    id: string; note_count: number; created_at: number
    expires_at: number; last_read_at: number | null
  }>()
  const journalRows = await env.DB.prepare(
    "SELECT grant_id, event, at FROM ai_journal ORDER BY id DESC LIMIT 50"
  ).all<{ grant_id: string; event: string; at: number }>()
  return json({
    ok: true,
    grants: (results ?? []).map(row => ({
      id: row.id,
      noteCount: Number(row.note_count),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      lastReadAt: row.last_read_at === null ? null : Number(row.last_read_at)
    })),
    journal: (journalRows.results ?? []).map(row => ({
      grantId: row.grant_id, event: row.event, at: Number(row.at)
    }))
  })
}

export async function deleteAiGrant(
  env: Env, id: string, now: number = Date.now()
): Promise<Response> {
  if (!UUID.test(id)) {
    return failure(400, "INVALID_GRANT", "Некорректный идентификатор.")
  }
  const res = await env.DB.prepare(
    "DELETE FROM ai_grants WHERE id = ?"
  ).bind(id).run()
  await dropPayloadChunks(env, "ai", id)
  const deleted = Number(res.meta?.changes ?? 0)
  if (deleted) await journal(env, id, "revoked", now)
  return json({ ok: true, deleted })
}

// Чтение пакета внешним шлюзом по токену mai_…: сервер отдаёт только
// шифротекст, ключ пакета в запросе не участвует и серверу неизвестен.
export async function readAiPackage(
  request: Request, env: Env, now: number = Date.now()
): Promise<Response> {
  const token = bearer(request)
  if (!token || !token.startsWith("mai_")) {
    return failure(401, "UNAUTHORIZED", "Нет доступа к пакету.")
  }
  const hash = await sha256Hex(token)
  const row = await env.DB.prepare(
    "SELECT id, payload, note_count, expires_at FROM ai_grants " +
    "WHERE token_hash = ?"
  ).bind(hash).first<{
    id: string; payload: string; note_count: number; expires_at: number
  }>()
  if (!row) {
    return failure(401, "UNAUTHORIZED", "Нет доступа к пакету.")
  }
  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(
      "DELETE FROM ai_grants WHERE id = ?"
    ).bind(row.id).run().catch(() => {})
    await dropPayloadChunks(env, "ai", row.id)
    return failure(401, "UNAUTHORIZED", "Срок AI-доступа истёк.")
  }
  const payload = await loadPayload(env, "ai", row.id, row.payload)
  if (payload === null) {
    return failure(500, "PACKAGE_DAMAGED",
      "AI-пакет повреждён на сервере.")
  }
  await env.DB.prepare(
    "UPDATE ai_grants SET last_read_at = ? WHERE id = ?"
  ).bind(now, row.id).run().catch(() => {})
  await journal(env, row.id, "read", now)
  return json({
    ok: true,
    id: row.id,
    payload,
    noteCount: Number(row.note_count),
    expiresAt: Number(row.expires_at)
  })
}
