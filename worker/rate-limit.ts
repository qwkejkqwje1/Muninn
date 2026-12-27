// Ограничение неудачных входов: 20 ответов 401 с заголовком
// Authorization за 10 минут с одного IP — дальше 429 до конца окна.
// Запросы без ключа не считаются: smoke-проверки и случайные пробы
// владельца счётчик не двигают и доступ не запирают.
//
// Окно фиксированное, от первой неудачи, а не скользящее. Верный
// главный ключ лимитер не блокирует и не считает: отозванное
// устройство с того же IP не должно запирать владельца (1.0.2).
// Счётчик живёт в памяти изолята:
// best-effort — сбрасывается при рестарте, разные колы Cloudflare
// считают отдельно. Строгий лимит (D1/Durable Object) — отдельной
// волной, если понадобится.

export const WINDOW_MS = 10 * 60 * 1000
export const MAX_FAILURES = 20
export const MAX_KEYS = 5000

export function createAuthLimiter(now: () => number = Date.now) {
  const entries = new Map<string, { count: number, resetAt: number }>()

  function current(ip: string) {
    const entry = entries.get(ip)
    if (entry && entry.resetAt <= now()) {
      entries.delete(ip)
      return undefined
    }
    return entry
  }

  return {
    // Сколько секунд ждать; 0 — запрос разрешён.
    retryAfter(ip: string): number {
      const entry = current(ip)
      return entry && entry.count >= MAX_FAILURES
        ? Math.ceil((entry.resetAt - now()) / 1000)
        : 0
    },
    failed(ip: string): void {
      const entry = current(ip)
      if (entry) {
        entry.count++
        return
      }
      if (entries.size >= MAX_KEYS) {
        // Самая старая запись ближе всех к истечению окна.
        const oldest = entries.keys().next().value
        if (oldest !== undefined) entries.delete(oldest)
      }
      entries.set(ip, { count: 1, resetAt: now() + WINDOW_MS })
    }
  }
}

const shared = createAuthLimiter()

export async function limitAuthFailures(
  request: Request,
  handle: () => Promise<Response>,
  limiter = shared,
  isMainKey?: () => Promise<boolean>
): Promise<Response> {
  const ip = request.headers.get("CF-Connecting-IP")
  if (!ip || !new URL(request.url).pathname.startsWith("/api/")) {
    return handle()
  }

  const wait = limiter.retryAfter(ip)
  if (wait && !(isMainKey && await isMainKey())) {
    return new Response(JSON.stringify({
      ok: false,
      code: "RATE_LIMITED",
      message: "Слишком много неудачных попыток. Повторите позже."
    }), {
      status: 429,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, private",
        "Retry-After": String(wait)
      }
    })
  }

  const response = await handle()
  if (response.status === 401 && request.headers.has("Authorization") &&
      !(isMainKey && await isMainKey())) {
    limiter.failed(ip)
  }
  return response
}
