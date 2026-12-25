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

import type { Access, Env } from "./env.js"

const encoder = new TextEncoder()

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text)))
  return Array.from(hash).map(b => b.toString(16).padStart(2, "0")).join("")
}

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const text = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return TOKEN_PREFIX + text
}

export function bearer(request: Request): string | null {
  const header = request.headers.get("Authorization")
  if (!header?.startsWith("Bearer ")) return null
  const value = header.slice(7)
  return value.length > 0 && value.length <= 256 ? value : null
}

// → { scope, deviceId } | null. Главный ключ проверяет вызывающий.
interface DeviceTokenRow {
  device_id: string
  scope: "full" | "inbox"
  last_used: number
  expires_at: number
}

export async function authenticateDevice(
  request: Request, env: Env, now: number = Date.now()
): Promise<Access | null> {
  const provided = bearer(request)
  if (!provided || !provided.startsWith(TOKEN_PREFIX)) return null

  const hash = await sha256Hex(provided)
  const row = await env.DB.prepare(
    "SELECT device_id, scope, last_used, expires_at " +
    "FROM device_tokens WHERE token_hash = ?"
  ).bind(hash).first<DeviceTokenRow>()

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
export async function issueDeviceToken(
  env: Env,
  { deviceId, name, scope }: { deviceId: string; name: string; scope: "full" | "inbox" },
  now: number = Date.now()
): Promise<{ token: string; expiresAt: number }> {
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

export async function revokeDeviceTokens(env: Env, deviceId: string): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM device_tokens WHERE device_id = ?"
  ).bind(deviceId).run()
}

// Виджет задач Pogodel (0.6.43): отдельный токен mwt_… в своей
// таблице (CHECK device_tokens не трогаем) и одна строка
// зашифрованного фида. Таблицы создаёт воркер, ручная миграция
// не нужна. В базе только SHA-256 токена, TTL 90 дней скользящий.
export const WIDGET_TOKEN_PREFIX = "mwt_"

export async function ensureWidgetTables(env: Env): Promise<void> {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS widget_tokens (" +
    "token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, " +
    "last_used INTEGER NOT NULL, expires_at INTEGER NOT NULL)"
  ).run()
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS widget_feed (" +
    "id INTEGER PRIMARY KEY CHECK (id = 1), " +
    "generation INTEGER NOT NULL, updated_at INTEGER NOT NULL, " +
    "payload TEXT NOT NULL)"
  ).run()
}

function newWidgetToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const text = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  return WIDGET_TOKEN_PREFIX + text
}

// Выпуск/перевыпуск: прежний токен виджета умирает сразу,
// действует ровно один.
export async function issueWidgetToken(
  env: Env, now: number = Date.now()
): Promise<{ token: string; expiresAt: number }> {
  await ensureWidgetTables(env)
  const token = newWidgetToken()
  const hash = await sha256Hex(token)
  await env.DB.prepare("DELETE FROM widget_tokens").run()
  await env.DB.prepare(
    "INSERT INTO widget_tokens " +
    "(token_hash, created_at, last_used, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(hash, now, now, now + TOKEN_TTL_MS).run()
  return { token, expiresAt: now + TOKEN_TTL_MS }
}

// Отзыв: токен и фид удаляются вместе — отключённый виджет не
// должен оставлять на сервере даже шифротекст задач.
export async function revokeWidgetToken(env: Env): Promise<void> {
  await ensureWidgetTables(env)
  await env.DB.prepare("DELETE FROM widget_tokens").run()
  await env.DB.prepare("DELETE FROM widget_feed").run()
}

// → { scope: "widget", deviceId: null } | null
export async function authenticateWidget(
  request: Request, env: Env, now: number = Date.now()
): Promise<Access | null> {
  const provided = bearer(request)
  if (!provided || !provided.startsWith(WIDGET_TOKEN_PREFIX)) return null

  await ensureWidgetTables(env)
  const hash = await sha256Hex(provided)
  const row = await env.DB.prepare(
    "SELECT last_used, expires_at FROM widget_tokens WHERE token_hash = ?"
  ).bind(hash).first<{ last_used: number; expires_at: number }>()
  if (!row) return null

  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(
      "DELETE FROM widget_tokens WHERE token_hash = ?"
    ).bind(hash).run().catch(() => {})
    return null
  }

  if (now - Number(row.last_used) >= TOUCH_AFTER_MS) {
    await env.DB.prepare(
      "UPDATE widget_tokens SET last_used = ?, expires_at = ? " +
      "WHERE token_hash = ?"
    ).bind(now, now + TOKEN_TTL_MS, hash).run().catch(() => {})
  }

  return { scope: "widget", deviceId: null }
}

export interface WidgetFeed {
  v: 1
  generation: number
  updatedAt: number
  payload: string
}

export async function putWidgetFeed(
  env: Env,
  { generation, updatedAt, payload }:
    { generation: number; updatedAt: number; payload: string }
): Promise<void> {
  await ensureWidgetTables(env)
  await env.DB.prepare(
    "INSERT INTO widget_feed (id, generation, updated_at, payload) " +
    "VALUES (1, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET generation = excluded.generation, " +
    "updated_at = excluded.updated_at, payload = excluded.payload"
  ).bind(generation, updatedAt, payload).run()
}

export async function getWidgetFeed(env: Env): Promise<WidgetFeed | null> {
  await ensureWidgetTables(env)
  const row = await env.DB.prepare(
    "SELECT generation, updated_at, payload FROM widget_feed WHERE id = 1"
  ).first<{ generation: number; updated_at: number; payload: string }>()
  if (!row) return null
  return {
    v: 1,
    generation: Number(row.generation),
    updatedAt: Number(row.updated_at),
    payload: String(row.payload)
  }
}
