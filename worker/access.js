// Доступ по токенам доверенных устройств.
//
// Серверный ключ доступа (MUNINN_ACCESS_TOKEN) остаётся «главным».
// После полного входа устройство получает собственный токен:
//   scope "full"  — всё, как у главного ключа (доверенное устройство);
//   scope "inbox" — только запись вырезок во входящий ящик
//                   (расширение браузера): читать хранилище с ним нельзя.
// В D1 лежит только SHA-256 токена. Токен отзывается удалением
// устройства и живёт TOKEN_TTL_MS с последнего использования.

export const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000
const TOUCH_AFTER_MS = 60 * 60 * 1000
export const TOKEN_PREFIX = "mdt_"

const encoder = new TextEncoder()

export async function sha256Hex(text) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text)))
  return Array.from(hash).map(b => b.toString(16).padStart(2, "0")).join("")
}

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const text = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return TOKEN_PREFIX + text
}

export function bearer(request) {
  const header = request.headers.get("Authorization")
  if (!header?.startsWith("Bearer ")) return null
  const value = header.slice(7)
  return value.length > 0 && value.length <= 256 ? value : null
}

// → { scope, deviceId } | null. Главный ключ проверяет вызывающий.
export async function authenticateDevice(request, env, now = Date.now()) {
  const provided = bearer(request)
  if (!provided || !provided.startsWith(TOKEN_PREFIX)) return null

  const hash = await sha256Hex(provided)
  const row = await env.DB.prepare(
    "SELECT device_id, scope, last_used, expires_at " +
    "FROM device_tokens WHERE token_hash = ?"
  ).bind(hash).first()

  if (!row) return null

  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(
      "DELETE FROM device_tokens WHERE token_hash = ?"
    ).bind(hash).run().catch(() => {})
    return null
  }

  // Скользящий срок: продлеваем не чаще раза в час, чтобы
  // не писать в базу на каждый запрос.
  if (now - Number(row.last_used) >= TOUCH_AFTER_MS) {
    await env.DB.prepare(
      "UPDATE device_tokens SET last_used = ?, expires_at = ? " +
      "WHERE token_hash = ?"
    ).bind(now, now + TOKEN_TTL_MS, hash).run().catch(() => {})
    await env.DB.prepare(
      "UPDATE devices SET last_seen = ? WHERE id = ?"
    ).bind(now, row.device_id).run().catch(() => {})
  }

  return { scope: row.scope, deviceId: row.device_id }
}

// Выдача токена. Прежний токен этого устройства и области
// заменяется: одно устройство — один действующий токен.
export async function issueDeviceToken(env, { deviceId, name, scope }, now = Date.now()) {
  const token = newToken()
  const hash = await sha256Hex(token)

  await env.DB.prepare(
    "DELETE FROM device_tokens WHERE device_id = ? AND scope = ?"
  ).bind(deviceId, scope).run()

  await env.DB.prepare(
    "INSERT INTO device_tokens " +
    "(token_hash, device_id, scope, created_at, last_used, expires_at) " +
    "VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(hash, deviceId, scope, now, now, now + TOKEN_TTL_MS).run()

  await env.DB.prepare(
    "INSERT INTO devices (id, name, created, last_seen) " +
    "VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET " +
    "name = excluded.name, last_seen = excluded.last_seen"
  ).bind(deviceId, name, now, now).run()

  return { token, expiresAt: now + TOKEN_TTL_MS }
}

export async function revokeDeviceTokens(env, deviceId) {
  await env.DB.prepare(
    "DELETE FROM device_tokens WHERE device_id = ?"
  ).bind(deviceId).run()
}
