import { describe, expect, it } from "vitest"
import worker, { SignalRoom } from "./index.js"
import { MAX_SOCKETS, TICKET_TTL_MS, TicketBook } from "./tickets.js"

function makeRoom() {
  const storageData = new Map()
  const sockets = []
  const state = {
    storage: {
      async get(key) { return storageData.get(key) },
      async put(key, value) { storageData.set(key, value) },
      async delete(key) { storageData.delete(key) }
    },
    getWebSockets: () => sockets,
    acceptWebSocket(socket) { sockets.push(socket) },
    setWebSocketAutoResponse() {}
  }
  return { room: new SignalRoom(state, {}), sockets, storageData }
}

function fakeSocket() {
  return {
    sent: [],
    send(message) { this.sent.push(message) },
    close() {}
  }
}

describe("TicketBook", () => {
  it("билет одноразовый: второй consume всегда false", () => {
    const book = new TicketBook()
    const { ticket, expiresAt } = book.issue(1_000)
    expect(expiresAt).toBe(1_000 + TICKET_TTL_MS)
    expect(book.consume(ticket, 2_000)).toBe(true)
    expect(book.consume(ticket, 2_000)).toBe(false)
  })

  it("истёкший билет не проходит и сгорает", () => {
    const book = new TicketBook()
    const { ticket } = book.issue(1_000)
    expect(book.consume(ticket, 1_000 + TICKET_TTL_MS)).toBe(false)
    expect(book.consume(ticket, 1_000)).toBe(false)
  })

  it("чужой и мусорный билеты не проходят", () => {
    const book = new TicketBook()
    book.issue(1_000)
    expect(book.consume("a".repeat(43), 1_000)).toBe(false)
    expect(book.consume("short", 1_000)).toBe(false)
    expect(book.consume(null, 1_000)).toBe(false)
  })

  it("потолок билетов вытесняет самые старые", () => {
    const book = new TicketBook(30_000, 3)
    const issued = []
    for (let i = 0; i < 5; i++) {
      issued.push(book.issue(1_000 + i, () =>
        "ticket-" + i + "-".repeat(40)).ticket)
    }
    expect(book.size).toBe(3)
    expect(book.consume(issued[0], 2_000)).toBe(false)
    expect(book.consume(issued[4], 2_000)).toBe(true)
  })
})

describe("SignalRoom", () => {
  it("выдаёт билет, кладёт в storage, consume одноразовый", async () => {
    const { room, storageData } = makeRoom()
    const response = await room.fetch(
      new Request("https://signal.internal/ticket", { method: "POST" }))
    expect(response.status).toBe(200)
    const { ticket, expiresAt } = await response.json()
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{32,128}$/)
    expect(expiresAt).toBeGreaterThan(Date.now())
    expect(storageData.has("ticket:" + ticket)).toBe(true)

    expect(await room.consumeTicket(ticket)).toBe(true)
    expect(await room.consumeTicket(ticket)).toBe(false)
    expect(storageData.has("ticket:" + ticket)).toBe(false)
  })

  it("билет из storage переживает потерю памяти DO, но не повтор", async () => {
    const { room, storageData } = makeRoom()
    const ticket = "b".repeat(43)
    storageData.set("ticket:" + ticket, Date.now() + 10_000)
    expect(await room.consumeTicket(ticket)).toBe(true)
    expect(await room.consumeTicket(ticket)).toBe(false)
  })

  it("истёкший билет из storage не проходит", async () => {
    const { room, storageData } = makeRoom()
    const ticket = "c".repeat(43)
    storageData.set("ticket:" + ticket, Date.now() - 1)
    expect(await room.consumeTicket(ticket)).toBe(false)
  })

  it("notify рассылает generation всем сокетам", async () => {
    const { room, sockets } = makeRoom()
    sockets.push(fakeSocket(), fakeSocket())
    const response = await room.fetch(new Request(
      "https://signal.internal/notify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generation: 42 })
      }))
    expect(response.status).toBe(200)
    expect((await response.json()).sockets).toBe(2)
    for (const socket of sockets) {
      expect(JSON.parse(socket.sent[0]))
        .toEqual({ type: "generation", generation: 42 })
    }
  })

  it("notify с мусорной generation — 400, сокеты молчат", async () => {
    const { room, sockets } = makeRoom()
    sockets.push(fakeSocket())
    const response = await room.fetch(new Request(
      "https://signal.internal/notify",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ generation: "42" })
      }))
    expect(response.status).toBe(400)
    expect(sockets[0].sent).toEqual([])
  })

  it("ws без upgrade — 426, с чужим билетом — 401", async () => {
    const { room } = makeRoom()
    const noUpgrade = await room.fetch(
      new Request("https://signal.internal/ws?ticket=" + "d".repeat(43)))
    expect(noUpgrade.status).toBe(426)

    const badTicket = await room.fetch(new Request(
      "https://signal.internal/ws?ticket=" + "d".repeat(43),
      { headers: { Upgrade: "websocket" } }))
    expect(badTicket.status).toBe(401)
  })

  it("потолок сокетов: MAX_SOCKETS живых — новый получает 503", async () => {
    const { room, sockets } = makeRoom()
    for (let i = 0; i < MAX_SOCKETS; i++) sockets.push(fakeSocket())
    const ticketResponse = await room.fetch(
      new Request("https://signal.internal/ticket", { method: "POST" }))
    const { ticket } = await ticketResponse.json()
    const response = await room.fetch(new Request(
      "https://signal.internal/ws?ticket=" + ticket,
      { headers: { Upgrade: "websocket" } }))
    expect(response.status).toBe(503)
  })

  it("неизвестный путь DO — 404", async () => {
    const { room } = makeRoom()
    const response = await room.fetch(
      new Request("https://signal.internal/nope"))
    expect(response.status).toBe(404)
  })
})

describe("signal worker default fetch", () => {
  it("прямой fetch без внутреннего заголовка — 404", async () => {
    const response = await worker.fetch(
      new Request("https://muninn-signal.example/ticket",
        { method: "POST" }),
      { SIGNAL_ROOM: { idFromName: () => ({}), get: () => ({}) } })
    expect(response.status).toBe(404)
  })

  it("с заголовком service binding запрос уходит в DO", async () => {
    let seen = null
    const env = {
      SIGNAL_ROOM: {
        idFromName: name => name,
        get: () => ({
          fetch: async (url, request) => {
            seen = { url, method: request.method }
            return new Response("ok")
          }
        })
      }
    }
    const response = await worker.fetch(
      new Request("https://muninn-signal.example/ticket",
        { method: "POST", headers: { "X-Muninn-Signal": "1" } }),
      env)
    expect(response.status).toBe(200)
    expect(seen.url).toBe("https://muninn-signal.internal/ticket")
    expect(seen.method).toBe("POST")
  })
})
