// 1.0.29: QR-сопряжение нового устройства.
//
// Поток: доверенное устройство (клиент сначала проверяет мастер-пароль
// локально) создаёт одноразовый код на 5 минут и показывает QR. Новое
// устройство предъявляет код и эфемерный публичный ключ ECDH. Старое
// устройство видит имя нового и подтверждает; пакет с ключом хранилища
// и свежесгенерированным токеном устройства шифруется на эфемерный ключ
// нового устройства. Сервер хранит только хэши кода/секрета получения,
// публичный ключ и шифротекст: ни пароль, ни ключ, ни токен открытым
// текстом сервер не видит. Токен генерирует старое устройство, серверу
// уходит только его SHA-256, как у обычных токенов устройств.

import { sha256Hex, TOKEN_TTL_MS } from "./access.js"
import type { Access, Env } from "./env.js"
import { failure, json, UUID_PATTERN } from "./shared.js"

export const PAIRING_TTL_MS = 5 * 60 * 1000
const MAX_ACTIVE_PER_CREATOR = 3
const MAX_CODE_ATTEMPTS = 10
const MAX_PAYLOAD_CHARS = 4096
const B64URL = /^[A-Za-z0-9_-]+$/
const HEX64 = /^[0-9a-f]{64}$/

interface PairingRow {
  id: string
  code_hash: string
  creator_device_id: string | null
  creator_admin: number
  vault_id: string
  status: string
  created_at: number
  expires_at: number
  attempts: number
  claim_device_id: string | null
  claim_name: string | null
  claim_public_key: string | null
  claim_secret_hash: string | null
  payload: string | null
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function body(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await request.json() as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function hexEqual(a: string, b: string): boolean {
  if (!HEX64.test(a) || !HEX64.test(b)) return false
  const left = Uint8Array.from(a.match(/../g)!, v => parseInt(v, 16))
  const right = Uint8Array.from(b.match(/../g)!, v => parseInt(v, 16))
  return crypto.subtle.timingSafeEqual(left, right)
}

async function row(env: Env, id: string): Promise<PairingRow | null> {
  if (!UUID_PATTERN.test(id)) return null
  return env.DB.prepare(
    "SELECT * FROM device_pairings WHERE id = ?"
  ).bind(id).first<PairingRow>()
}

function isCreator(access: Access, pairing: PairingRow): boolean {
  return pairing.creator_admin
    ? access.admin === true
    : access.deviceId !== null &&
      access.deviceId === pairing.creator_device_id
}

async function expireIfNeeded(
  env: Env, pairing: PairingRow, now: number
): Promise<string> {
  if (pairing.expires_at > now ||
      ["consumed", "cancelled", "expired"].includes(pairing.status)) {
    return pairing.status
  }
  await env.DB.prepare(
    "UPDATE device_pairings SET status = 'expired', payload = NULL " +
    "WHERE id = ? AND status IN ('pending', 'claimed', 'approved')"
  ).bind(pairing.id).run().catch(() => {})
  return "expired"
}

// Неудачные claim/result по IP: код неугадываем (32 байта), лимит —
// от спама и перебора id. Память изолята, best-effort, как auth-лимитер.
const CLAIM_WINDOW_MS = 10 * 60 * 1000
const MAX_CLAIM_FAILURES = 20
const claimFailures = new Map<string, { count: number; resetAt: number }>()

function claimRetryAfter(request: Request, now: number): number {
  const ip = request.headers.get("CF-Connecting-IP")
  if (!ip) return 0
  const entry = claimFailures.get(ip)
  if (!entry) return 0
  if (entry.resetAt <= now) {
    claimFailures.delete(ip)
    return 0
  }
  return entry.count >= MAX_CLAIM_FAILURES
    ? Math.ceil((entry.resetAt - now) / 1000) : 0
}

function noteClaimFailure(request: Request, now: number): void {
  const ip = request.headers.get("CF-Connecting-IP")
  if (!ip) return
  const entry = claimFailures.get(ip)
  if (entry && entry.resetAt > now) entry.count++
  else {
    if (claimFailures.size >= 5000) {
      const oldest = claimFailures.keys().next().value
      if (oldest !== undefined) claimFailures.delete(oldest)
    }
    claimFailures.set(ip, { count: 1, resetAt: now + CLAIM_WINDOW_MS })
  }
}

function rateLimited(retryAfter: number): Response {
  return json({
    ok: false,
    code: "RATE_LIMITED",
    message: "Слишком много попыток сопряжения. Повторите позже."
  }, 429, { "Retry-After": String(retryAfter) })
}

const invalidPairing = () => failure(
  401, "PAIRING_INVALID",
  "Код сопряжения неверен, истёк или уже использован. " +
  "Создайте новый QR на доверенном устройстве.")

// Создание кода: только полный доступ (главный ключ или доверенное
// устройство). Мастер-пароль проверяет клиент до вызова: сервер его
// не видит и проверить не может.
export async function createPairing(
  request: Request, env: Env, access: Access, now: number = Date.now()
): Promise<Response> {
  const data = await body(request)
  const vaultId = data?.vaultId
  if (typeof vaultId !== "string" || !UUID_PATTERN.test(vaultId)) {
    return failure(400, "INVALID_PAIRING", "Некорректный запрос сопряжения.")
  }
  await env.DB.prepare(
    "DELETE FROM device_pairings WHERE expires_at < ?"
  ).bind(now - 24 * 60 * 60 * 1000).run().catch(() => {})

  const active = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM device_pairings " +
    "WHERE status IN ('pending', 'claimed') AND expires_at > ? AND " +
    (access.admin
      ? "creator_admin = 1"
      : "creator_admin = 0 AND creator_device_id = ?")
  ).bind(...(access.admin ? [now] : [now, access.deviceId]))
    .first<{ n: number }>()
  if (Number(active?.n ?? 0) >= MAX_ACTIVE_PER_CREATOR) {
    return failure(429, "PAIRING_LIMIT",
      "Уже есть активные коды сопряжения. Дождитесь их истечения " +
      "или отмените прежний QR.")
  }

  const id = crypto.randomUUID()
  const code = randomCode()
  const expiresAt = now + PAIRING_TTL_MS
  await env.DB.prepare(
    "INSERT INTO device_pairings " +
    "(id, code_hash, creator_device_id, creator_admin, vault_id, " +
    "status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)"
  ).bind(
    id, await sha256Hex(code),
    access.admin ? null : access.deviceId,
    access.admin ? 1 : 0, vaultId, now, expiresAt
  ).run()
  return json({ ok: true, id, code, expiresAt }, 201)
}

// Новое устройство предъявляет код из QR. Без авторизации: доступ даёт
// сам одноразовый код, первая успешная заявка его сжигает.
export async function claimPairing(
  request: Request, env: Env, now: number = Date.now()
): Promise<Response> {
  const wait = claimRetryAfter(request, now)
  if (wait) return rateLimited(wait)
  const data = await body(request)
  const id = data?.id
  const code = data?.code
  const deviceId = data?.deviceId
  const name = typeof data?.name === "string" ? data.name.trim() : ""
  const publicKey = data?.publicKey
  const claimSecretHash = data?.claimSecretHash
  if (
    typeof id !== "string" || !UUID_PATTERN.test(id) ||
    typeof code !== "string" || code.length < 32 || code.length > 64 ||
    !B64URL.test(code) ||
    typeof deviceId !== "string" || !UUID_PATTERN.test(deviceId) ||
    !name || name.length > 80 ||
    typeof publicKey !== "string" || publicKey.length < 80 ||
    publicKey.length > 256 || !B64URL.test(publicKey) ||
    typeof claimSecretHash !== "string" || !HEX64.test(claimSecretHash)
  ) {
    noteClaimFailure(request, now)
    return invalidPairing()
  }

  const pairing = await row(env, id)
  if (!pairing || !hexEqual(await sha256Hex(code), pairing.code_hash)) {
    if (pairing && pairing.status === "pending") {
      const attempts = Number(pairing.attempts) + 1
      await env.DB.prepare(
        "UPDATE device_pairings SET attempts = ?, " +
        "status = CASE WHEN ? >= ? THEN 'cancelled' ELSE status END " +
        "WHERE id = ? AND status = 'pending'"
      ).bind(attempts, attempts, MAX_CODE_ATTEMPTS, id).run().catch(() => {})
    }
    noteClaimFailure(request, now)
    return invalidPairing()
  }
  const status = await expireIfNeeded(env, pairing, now)
  if (status !== "pending") {
    noteClaimFailure(request, now)
    return invalidPairing()
  }

  // Заявка с ID уже доверенного устройства заменила бы его токен при
  // подтверждении. Переподключение того же устройства — после отзыва.
  const existingToken = await env.DB.prepare(
    "SELECT token_hash FROM device_tokens " +
    "WHERE device_id = ? AND scope = 'full' AND expires_at > ?"
  ).bind(deviceId, now).first()
  if (existingToken) {
    return failure(409, "PAIRING_DEVICE_EXISTS",
      "Это устройство уже доверенное. Отзовите его в списке устройств " +
      "на старом устройстве и создайте новый QR.")
  }

  const claimed = await env.DB.prepare(
    "UPDATE device_pairings SET status = 'claimed', claim_device_id = ?, " +
    "claim_name = ?, claim_public_key = ?, claim_secret_hash = ? " +
    "WHERE id = ? AND status = 'pending' AND expires_at > ?"
  ).bind(deviceId, name, publicKey, claimSecretHash, id, now).run()
  if (claimed.meta.changes !== 1) {
    noteClaimFailure(request, now)
    return invalidPairing()
  }
  return json({
    ok: true, status: "claimed",
    vaultId: pairing.vault_id, expiresAt: pairing.expires_at
  })
}

// Старое устройство опрашивает заявку, чтобы показать имя нового.
export async function pairingStatus(
  request: Request, env: Env, access: Access, now: number = Date.now()
): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? ""
  const pairing = await row(env, id)
  if (!pairing || !isCreator(access, pairing)) {
    return failure(404, "PAIRING_NOT_FOUND", "Сопряжение не найдено.")
  }
  const status = await expireIfNeeded(env, pairing, now)
  return json({
    ok: true,
    status,
    vaultId: pairing.vault_id,
    expiresAt: pairing.expires_at,
    claim: pairing.claim_device_id ? {
      deviceId: pairing.claim_device_id,
      name: pairing.claim_name,
      publicKey: pairing.claim_public_key
    } : null
  })
}

// Подтверждение на старом устройстве: шифротекст пакета и хэш токена,
// который старое устройство сгенерировало и положило внутрь пакета.
export async function approvePairing(
  request: Request, env: Env, access: Access, now: number = Date.now()
): Promise<Response> {
  const data = await body(request)
  const id = data?.id
  const tokenHash = data?.tokenHash
  const payload = data?.payload
  if (
    typeof id !== "string" || !UUID_PATTERN.test(id) ||
    typeof tokenHash !== "string" || !HEX64.test(tokenHash) ||
    typeof payload !== "string" || !payload ||
    payload.length > MAX_PAYLOAD_CHARS
  ) {
    return failure(400, "INVALID_PAIRING", "Некорректное подтверждение сопряжения.")
  }
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    const keys = Object.keys(parsed).sort().join(",")
    if (parsed.v !== 1 || keys !== "cipher,epk,iv,v" ||
        typeof parsed.epk !== "string" || !B64URL.test(parsed.epk) ||
        typeof parsed.iv !== "string" || !B64URL.test(parsed.iv) ||
        typeof parsed.cipher !== "string" || !B64URL.test(parsed.cipher)) {
      throw new Error("bad payload")
    }
  } catch {
    return failure(400, "INVALID_PAIRING", "Некорректный пакет сопряжения.")
  }

  const pairing = await row(env, id)
  if (!pairing || !isCreator(access, pairing)) {
    return failure(404, "PAIRING_NOT_FOUND", "Сопряжение не найдено.")
  }
  const status = await expireIfNeeded(env, pairing, now)
  if (status !== "claimed" || !pairing.claim_device_id ||
      !pairing.claim_name) {
    return failure(409, "PAIRING_STATE",
      "Заявка сопряжения уже не ждёт подтверждения.")
  }

  const approved = await env.DB.prepare(
    "UPDATE device_pairings SET status = 'approved', payload = ? " +
    "WHERE id = ? AND status = 'claimed' AND expires_at > ?"
  ).bind(payload, id, now).run()
  if (approved.meta.changes !== 1) {
    return failure(409, "PAIRING_STATE",
      "Заявка сопряжения уже не ждёт подтверждения.")
  }

  try {
    await env.DB.prepare(
      "DELETE FROM device_tokens WHERE device_id = ? AND scope = 'full'"
    ).bind(pairing.claim_device_id).run()
    await env.DB.prepare(
      "INSERT INTO device_tokens " +
      "(token_hash, device_id, scope, created_at, last_used, expires_at, " +
      "issued_by_device_id) VALUES (?, ?, 'full', ?, ?, ?, ?)"
    ).bind(
      tokenHash, pairing.claim_device_id, now, now, now + TOKEN_TTL_MS,
      pairing.creator_admin ? null : pairing.creator_device_id
    ).run()
    await env.DB.prepare(
      "INSERT INTO devices (id, name, created, last_seen) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
      "last_seen = excluded.last_seen"
    ).bind(pairing.claim_device_id, pairing.claim_name, now, now).run()
  } catch (error) {
    await env.DB.prepare(
      "UPDATE device_pairings SET status = 'claimed', payload = NULL " +
      "WHERE id = ? AND status = 'approved'"
    ).bind(id).run().catch(() => {})
    throw error
  }
  return json({ ok: true, status: "approved" })
}

export async function cancelPairing(
  request: Request, env: Env, access: Access, now: number = Date.now()
): Promise<Response> {
  const data = await body(request)
  const id = data?.id
  if (typeof id !== "string" || !UUID_PATTERN.test(id)) {
    return failure(400, "INVALID_PAIRING", "Некорректный запрос сопряжения.")
  }
  const pairing = await row(env, id)
  if (!pairing || !isCreator(access, pairing)) {
    return failure(404, "PAIRING_NOT_FOUND", "Сопряжение не найдено.")
  }
  const status = await expireIfNeeded(env, pairing, now)
  if (status === "consumed" || status === "cancelled" || status === "expired") {
    return json({ ok: true, status })
  }
  const cancelled = await env.DB.prepare(
    "UPDATE device_pairings SET status = 'cancelled', payload = NULL " +
    "WHERE id = ? AND status IN ('pending', 'claimed', 'approved')"
  ).bind(id).run()
  // Подтверждённое, но не забранное сопряжение: токен уже выпущен —
  // отмена обязана его отозвать.
  if (cancelled.meta.changes === 1 && status === "approved" &&
      pairing.claim_device_id) {
    await env.DB.prepare(
      "DELETE FROM device_tokens WHERE device_id = ? AND scope = 'full'"
    ).bind(pairing.claim_device_id).run().catch(() => {})
  }
  return json({ ok: true, status: "cancelled" })
}

// Новое устройство забирает пакет по секрету, хэш которого прислало
// при заявке. Пакет отдаётся ровно один раз.
export async function pairingResult(
  request: Request, env: Env, now: number = Date.now()
): Promise<Response> {
  const wait = claimRetryAfter(request, now)
  if (wait) return rateLimited(wait)
  const data = await body(request)
  const id = data?.id
  const claimSecret = data?.claimSecret
  if (
    typeof id !== "string" || !UUID_PATTERN.test(id) ||
    typeof claimSecret !== "string" || claimSecret.length < 32 ||
    claimSecret.length > 64 || !B64URL.test(claimSecret)
  ) {
    noteClaimFailure(request, now)
    return invalidPairing()
  }
  const pairing = await row(env, id)
  if (!pairing || !pairing.claim_secret_hash ||
      !hexEqual(await sha256Hex(claimSecret), pairing.claim_secret_hash)) {
    noteClaimFailure(request, now)
    return invalidPairing()
  }
  const status = await expireIfNeeded(env, pairing, now)
  if (status === "claimed") {
    return json({ ok: true, status, expiresAt: pairing.expires_at })
  }
  if (status !== "approved" || !pairing.payload) {
    return failure(410, "PAIRING_GONE",
      "Сопряжение завершено, отменено или истекло. Создайте новый QR.")
  }
  const consumed = await env.DB.prepare(
    "UPDATE device_pairings SET status = 'consumed', payload = NULL " +
    "WHERE id = ? AND status = 'approved' AND expires_at > ?"
  ).bind(id, now).run()
  if (consumed.meta.changes !== 1) {
    return failure(410, "PAIRING_GONE",
      "Сопряжение завершено, отменено или истекло. Создайте новый QR.")
  }
  return json({ ok: true, status: "approved", payload: pairing.payload })
}
