// Одноразовые билеты для WebSocket-подключения к SignalRoom.
//
// WebSocket из браузера нельзя авторизовать заголовком Authorization,
// поэтому клиент сначала авторизованным POST получает билет, а сокет
// открывает с билетом в URL. Билет живёт ~30 с и сгорает при первом
// использовании — даже если уже истёк, второй попытки с ним нет.

export const TICKET_TTL_MS = 30_000
export const MAX_TICKETS = 100
export const MAX_SOCKETS = 50

const TICKET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/

export function validTicketFormat(ticket) {
  return typeof ticket === "string" && TICKET_PATTERN.test(ticket)
}

export function randomTicket() {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
}

// Книга билетов в памяти Durable Object. DO дополнительно кладёт билет
// в своё storage, чтобы гибернация между выдачей и подключением его не
// теряла; здесь — чистая логика, она же покрыта тестами.
export class TicketBook {
  constructor(ttlMs = TICKET_TTL_MS, maxTickets = MAX_TICKETS) {
    this.ttlMs = ttlMs
    this.maxTickets = maxTickets
    this.tickets = new Map() // ticket -> expiresAt
  }

  get size() {
    return this.tickets.size
  }

  prune(now) {
    for (const [ticket, expiresAt] of this.tickets) {
      if (expiresAt <= now) this.tickets.delete(ticket)
    }
  }

  issue(now = Date.now(), makeTicket = randomTicket) {
    this.prune(now)
    // Потолок на случай спама выдачей: вытесняем самые старые.
    while (this.tickets.size >= this.maxTickets) {
      const oldest = this.tickets.keys().next().value
      if (oldest === undefined) break
      this.tickets.delete(oldest)
    }
    const ticket = makeTicket()
    const expiresAt = now + this.ttlMs
    this.tickets.set(ticket, expiresAt)
    return { ticket, expiresAt }
  }

  // Одноразовость: билет удаляется до проверки срока, повторный
  // consume с тем же билетом всегда false.
  consume(ticket, now = Date.now()) {
    if (!validTicketFormat(ticket)) return false
    const expiresAt = this.tickets.get(ticket)
    this.tickets.delete(ticket)
    return expiresAt !== undefined && expiresAt > now
  }

  forget(ticket) {
    this.tickets.delete(ticket)
  }
}
