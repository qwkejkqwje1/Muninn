import { describe, expect, it } from "vitest"
import {
  MAX_FAILURES, MAX_KEYS, WINDOW_MS,
  createAuthLimiter, limitAuthFailures
} from "./rate-limit.js"

function request({ ip = "203.0.113.7", auth = true, path = "/api/v1/head" } = {}) {
  const headers = {}
  if (ip) headers["CF-Connecting-IP"] = ip
  if (auth) headers.Authorization = "Bearer wrong"
  return new Request("https://muninn.example" + path, { headers })
}

const unauthorized = async () => new Response("{}", { status: 401 })
const ok = async () => new Response("{}", { status: 200 })

describe("limitAuthFailures", () => {
  it("после 20 неудач с ключом 21-й запрос получает 429", async () => {
    let now = 1_000_000
    const limiter = createAuthLimiter(() => now)
    for (let i = 0; i < MAX_FAILURES; i++) {
      const response = await limitAuthFailures(request(), unauthorized, limiter)
      expect(response.status).toBe(401)
    }
    const blocked = await limitAuthFailures(request(), ok, limiter)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get("Retry-After")).toBe("600")
    expect(blocked.headers.get("Cache-Control")).toContain("no-store")
    const body = await blocked.json()
    expect(body).toMatchObject({ ok: false, code: "RATE_LIMITED" })

    // Retry-After убывает со временем, окно фиксированное.
    now += 60_000
    const later = await limitAuthFailures(request(), ok, limiter)
    expect(later.status).toBe(429)
    expect(later.headers.get("Retry-After")).toBe("540")

    // Окно истекло — снова можно.
    now += WINDOW_MS
    const after = await limitAuthFailures(request(), ok, limiter)
    expect(after.status).toBe(200)
  })

  it("401 без Authorization не считается", async () => {
    const limiter = createAuthLimiter(() => 0)
    for (let i = 0; i < MAX_FAILURES + 5; i++) {
      const response = await limitAuthFailures(
        request({ auth: false }), unauthorized, limiter)
      expect(response.status).toBe(401)
    }
    const withKey = await limitAuthFailures(request(), ok, limiter)
    expect(withKey.status).toBe(200)
  })

  it("не-/api/ пути и успешные ответы не считаются", async () => {
    const limiter = createAuthLimiter(() => 0)
    for (let i = 0; i < MAX_FAILURES + 5; i++) {
      await limitAuthFailures(request({ path: "/" }), unauthorized, limiter)
      await limitAuthFailures(request(), ok, limiter)
    }
    const response = await limitAuthFailures(request(), ok, limiter)
    expect(response.status).toBe(200)
  })

  it("без CF-Connecting-IP лимитер пропускает", async () => {
    const limiter = createAuthLimiter(() => 0)
    for (let i = 0; i < MAX_FAILURES + 5; i++) {
      await limitAuthFailures(request({ ip: null }), unauthorized, limiter)
    }
    const response = await limitAuthFailures(
      request({ ip: null }), ok, limiter)
    expect(response.status).toBe(200)
  })

  it("разные IP независимы", async () => {
    const limiter = createAuthLimiter(() => 0)
    for (let i = 0; i < MAX_FAILURES; i++) {
      await limitAuthFailures(request(), unauthorized, limiter)
    }
    const other = await limitAuthFailures(
      request({ ip: "198.51.100.9" }), ok, limiter)
    expect(other.status).toBe(200)
    const same = await limitAuthFailures(request(), ok, limiter)
    expect(same.status).toBe(429)
  })

  it("верный главный ключ не блокируется чужими неудачами с того же IP", async () => {
    const limiter = createAuthLimiter(() => 0)
    // Отозванное устройство с того же IP набрало лимит.
    for (let i = 0; i < MAX_FAILURES; i++) {
      await limitAuthFailures(request(), unauthorized, limiter,
        async () => false)
    }
    const stranger = await limitAuthFailures(request(), ok, limiter,
      async () => false)
    expect(stranger.status).toBe(429)
    // Владелец с верным главным ключом проходит.
    const owner = await limitAuthFailures(request(), ok, limiter,
      async () => true)
    expect(owner.status).toBe(200)
  })

  it("MAX_KEYS: переполнение вытесняет старую запись, не падает", () => {
    const limiter = createAuthLimiter(() => 0)
    for (let i = 0; i <= MAX_KEYS; i++) {
      limiter.failed("ip-" + i)
    }
    // ip-0 вытеснен: ещё 19 неудач не запирают, 20-я запирает.
    for (let i = 0; i < MAX_FAILURES - 1; i++) limiter.failed("ip-0")
    expect(limiter.retryAfter("ip-0")).toBe(0)
    limiter.failed("ip-0")
    expect(limiter.retryAfter("ip-0")).toBeGreaterThan(0)
  })
})
