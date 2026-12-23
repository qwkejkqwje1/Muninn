// Muninn signal: мгновенный сигнал «появилась новая generation»
// через Durable Object SignalRoom.
//
// Отдельный воркер без публичного адреса: workers_dev=false, маршрутов
// нет. Доступ только из Pages-воркера Muninn — либо durable_objects
// binding с script_name этого воркера (env.SIGNAL — namespace, вызовы
// идут прямо в DO), либо service binding (env.SIGNAL.fetch с внутренним
// заголовком X-Muninn-Signal). Прямой fetch без этого заголовка = 404.
//
// Содержимого хранилища здесь нет и быть не может: по сокету ходит
// только номер generation, клиент после сигнала сам тянет шифротекст
// обычным авторизованным API.

import {
  MAX_SOCKETS,
  TicketBook,
  validTicketFormat
} from "./tickets.js"

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff"
    }
  })
}

export class SignalRoom {
  constructor(state, env) {
    this.state = state
    this.env = env
    this.book = new TicketBook()
    // ping/pong отвечает рантайм, DO не просыпается ради keepalive
    // и может гибернировать с живыми сокетами.
    try {
      if (typeof WebSocketRequestResponsePair !== "undefined" &&
          typeof state.setWebSocketAutoResponse === "function") {
        state.setWebSocketAutoResponse(
          new WebSocketRequestResponsePair("ping", "pong"))
      }
    } catch { /* без auto-response ping обработает webSocketMessage */ }
  }

  async issueTicket() {
    const { ticket, expiresAt } = this.book.issue()
    // Копия в storage: гибернация DO между выдачей билета и
    // подключением сокета не должна его терять.
    try {
      await this.state.storage.put("ticket:" + ticket, expiresAt)
    } catch { /* память DO — основной путь, storage страховка */ }
    return json({ ok: true, ticket, expiresAt })
  }

  async consumeTicket(ticket) {
    if (!validTicketFormat(ticket)) return false
    const inMemory = this.book.consume(ticket)
    let stored = null
    try {
      stored = await this.state.storage.get("ticket:" + ticket)
      // Сгорает при первом использовании в любом случае.
      await this.state.storage.delete("ticket:" + ticket)
    } catch { /* storage недоступно — решает память */ }
    if (inMemory) return true
    return typeof stored === "number" && stored > Date.now()
  }

  async notify(request) {
    let body
    try { body = await request.json() } catch { body = null }
    const generation = body?.generation
    if (!Number.isSafeInteger(generation) || generation < 1) {
      return json({ ok: false, code: "INVALID_GENERATION" }, 400)
    }
    const message = JSON.stringify({ type: "generation", generation })
    let delivered = 0
    for (const socket of this.state.getWebSockets()) {
      try {
        socket.send(message)
        delivered++
      } catch { /* мёртвый сокет закроет рантайм */ }
    }
    return json({ ok: true, generation, sockets: delivered })
  }

  async connect(request, url) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return json({ ok: false, code: "UPGRADE_REQUIRED" }, 426)
    }
    const ticket = url.searchParams.get("ticket")
    if (!(await this.consumeTicket(ticket))) {
      return json({ ok: false, code: "TICKET_INVALID" }, 401)
    }
    if (this.state.getWebSockets().length >= MAX_SOCKETS) {
      return json({ ok: false, code: "TOO_MANY_SOCKETS" }, 503)
    }
    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    // Hibernatable WebSocket: DO может спать, сокеты живут.
    this.state.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/ticket" && request.method === "POST") {
      return this.issueTicket()
    }
    if (url.pathname === "/notify" && request.method === "POST") {
      return this.notify(request)
    }
    if (url.pathname === "/ws" && request.method === "GET") {
      return this.connect(request, url)
    }
    return json({ ok: false, code: "NOT_FOUND" }, 404)
  }

  webSocketMessage(socket, message) {
    // С auto-response ping сюда не доходит; это запасной путь.
    if (message === "ping") {
      try { socket.send("pong") } catch { /* сокет уже мёртв */ }
    }
  }

  webSocketClose(socket) {
    try { socket.close() } catch { /* уже закрыт */ }
  }

  webSocketError(socket) {
    try { socket.close() } catch { /* уже закрыт */ }
  }
}

export default {
  async fetch(request, env) {
    // Прямой доступ закрыт: публичного адреса у воркера нет
    // (workers_dev=false), а service binding из Pages помечает
    // запросы внутренним заголовком. Без него — 404, как будто
    // воркера не существует.
    if (request.headers.get("X-Muninn-Signal") !== "1" ||
        !env.SIGNAL_ROOM) {
      return json({ ok: false, code: "NOT_FOUND" }, 404)
    }
    const id = env.SIGNAL_ROOM.idFromName("muninn")
    const stub = env.SIGNAL_ROOM.get(id)
    const url = new URL(request.url)
    return stub.fetch(
      "https://muninn-signal.internal" + url.pathname + url.search,
      request)
  }
}
