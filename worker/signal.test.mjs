import { describe, expect, it } from "vitest"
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

function authHeaders(extra = {}) {
  return { Authorization: "Bearer " + TOKEN, ...extra }
}

function baseEnv(extra = {}) {
  return { MUNINN_ACCESS_TOKEN: TOKEN, ...extra }
}

describe("signal endpoints в Pages-воркере", () => {
  it("без binding SIGNAL билет — 501, клиент остаётся на polling", async () => {
    const response = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ticket",
        { method: "POST", headers: authHeaders() }),
      baseEnv())
    expect(response.status).toBe(501)
    expect((await response.json()).code).toBe("SIGNAL_UNAVAILABLE")
  })

  it("билет без авторизации — 401", async () => {
    const response = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ticket",
        { method: "POST" }),
      baseEnv())
    expect(response.status).toBe(401)
  })

  it("с service binding билет проксируется с внутренним заголовком", async () => {
    let seen = null
    const env = baseEnv({
      SIGNAL: {
        fetch: async (url, init) => {
          seen = { url, headers: new Headers(init.headers) }
          return Response.json({
            ok: true,
            ticket: "t".repeat(43),
            expiresAt: 123
          })
        }
      }
    })
    const response = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ticket",
        { method: "POST", headers: authHeaders() }),
      env)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ticket).toBe("t".repeat(43))
    expect(body.expiresAt).toBe(123)
    expect(seen.url).toBe("https://muninn-signal.internal/ticket")
    expect(seen.headers.get("X-Muninn-Signal")).toBe("1")
  })

  it("с DO binding билет идёт прямо в stub", async () => {
    let seenUrl = null
    const env = baseEnv({
      SIGNAL: {
        idFromName: name => name,
        get: () => ({
          fetch: async url => {
            seenUrl = url
            return Response.json({
              ok: true, ticket: "u".repeat(43), expiresAt: 456
            })
          }
        })
      }
    })
    const response = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ticket",
        { method: "POST", headers: authHeaders() }),
      env)
    expect(response.status).toBe(200)
    expect(seenUrl).toBe("https://muninn-signal.internal/ticket")
  })

  it("signal-воркер упал — 502, а не 500", async () => {
    const env = baseEnv({
      SIGNAL: {
        fetch: async () => { throw new Error("down") }
      }
    })
    const response = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ticket",
        { method: "POST", headers: authHeaders() }),
      env)
    expect(response.status).toBe(502)
  })

  it("сокет без binding — 501, с мусорным билетом — 400", async () => {
    const ticket = "v".repeat(43)
    const noBinding = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ws?ticket=" + ticket,
        { headers: { Upgrade: "websocket" } }),
      baseEnv())
    expect(noBinding.status).toBe(501)

    const badTicket = await worker.fetch(
      new Request("https://muninn.test/api/v1/signal/ws?ticket=nope",
        { headers: { Upgrade: "websocket" } }),
      baseEnv())
    expect(badTicket.status).toBe(400)
  })

  it("сокет с чужим origin — 403 до проверки билета", async () => {
    const response = await worker.fetch(
      new Request(
        "https://muninn.test/api/v1/signal/ws?ticket=" + "v".repeat(43),
        {
          headers: {
            Upgrade: "websocket",
            Origin: "https://evil.example"
          }
        }),
      baseEnv())
    expect(response.status).toBe(403)
  })
})
