// Signal-воркер (опциональный): билеты и WebSocket. Выделено из
// index.ts в 1.0.3 механически.
import type { Env } from "./env.js"
import { failure, json } from "./shared.js"

// Signal (опционально): отдельный воркер muninn-signal с Durable
// Object SignalRoom, доступ только через binding SIGNAL из Pages.
// Нет binding — endpoint билета 501, клиент остаётся на polling,
// публикация никого не уведомляет и не ломается. Binding может быть
// durable_objects с script_name (env.SIGNAL — namespace DO) или
// service binding (env.SIGNAL.fetch, помечаем запросы внутренним
// заголовком — прямой fetch signal-воркера без него получает 404).
function signalFetch(
  env: Env, path: string, init: RequestInit = {}
): Promise<Response> | null {
  const binding = env.SIGNAL as
    (Partial<DurableObjectNamespace> & Partial<Fetcher>) | undefined
  if (!binding) return null
  if (typeof binding.idFromName === "function" &&
      typeof binding.get === "function") {
    const stub = (binding as DurableObjectNamespace)
      .get((binding as DurableObjectNamespace).idFromName("muninn"))
    return stub.fetch("https://muninn-signal.internal" + path, init)
  }
  if (typeof binding.fetch === "function") {
    const headers = new Headers(init.headers)
    headers.set("X-Muninn-Signal", "1")
    return (binding as Fetcher).fetch(
      "https://muninn-signal.internal" + path, { ...init, headers })
  }
  return null
}

// Уведомление о новой generation после publish head. Best-effort:
// сигнал не должен задерживать или ломать публикацию. Без ctx
// (тесты) — просто запускаем и не ждём.
export function notifySignal(
  env: Env, ctx: ExecutionContext | null | undefined, generation: number
): void {
  let pending: Promise<Response> | null
  try {
    pending = signalFetch(env, "/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation })
    })
  } catch {
    return
  }
  if (!pending) return
  const guarded = Promise.resolve(pending).catch(() => {})
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(guarded)
  }
}

// Одноразовый билет для WebSocket: выдаётся только авторизованным
// POST с полным доступом (область проверяет api()).
export async function signalTicket(env: Env): Promise<Response> {
  const pending = signalFetch(env, "/ticket", { method: "POST" })
  if (!pending) {
    return failure(
      501, "SIGNAL_UNAVAILABLE",
      "Мгновенные уведомления не подключены.")
  }
  let response: Response
  try {
    response = await pending
  } catch {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер недоступен.")
  }
  let data: { ticket?: unknown; expiresAt?: unknown } | null = null
  try { data = await response.json() } catch { /* ниже 502 */ }
  if (!response.ok || typeof data?.ticket !== "string" || !data.ticket) {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер не выдал билет.")
  }
  return json({
    ok: true,
    ticket: data.ticket,
    expiresAt: typeof data.expiresAt === "number"
      ? data.expiresAt
      : Date.now() + 30000
  })
}

// Сокет: заголовком не авторизуется, доступ даёт одноразовый билет
// в URL (выдан авторизованным POST, живёт ~30 с, сгорает в DO).
// Поэтому маршрут идёт мимо проверки Authorization в api(), но с
// теми же проверками origin.
export async function signalSocket(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get("Origin")
  if (origin && origin !== url.origin) {
    return failure(403, "ORIGIN_DENIED", "Запрос отклонён.")
  }
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return failure(403, "CROSS_SITE_DENIED", "Запрос отклонён.")
  }
  const ticket = url.searchParams.get("ticket") || ""
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) {
    return failure(400, "TICKET_INVALID", "Некорректный билет.")
  }
  const pending = signalFetch(
    env, "/ws?ticket=" + encodeURIComponent(ticket),
    { method: "GET", headers: request.headers })
  if (!pending) {
    return failure(
      501, "SIGNAL_UNAVAILABLE",
      "Мгновенные уведомления не подключены.")
  }
  try {
    return await pending
  } catch {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер недоступен.")
  }
}
