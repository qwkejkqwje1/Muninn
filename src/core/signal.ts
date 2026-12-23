// Клиент мгновенного сигнала о новой generation (signal-воркер с
// Durable Object, см. signal-worker/). Сокет несёт только номер
// generation: по сигналу App дёргает обычный pullRemote, шифротекст
// тянется авторизованным API как раньше.
//
// Деградация честная: нет binding SIGNAL на сервере — endpoint билета
// отвечает 501, клиент остаётся на polling 10 с и раз в минуту пробует
// снова. Живой сокет — polling раз в 60 с как страховка.

import { currentAccessToken } from "./cloud-client"

export type SignalState = "off" | "connecting" | "live"

export const POLL_WITHOUT_SIGNAL_MS = 10_000
export const POLL_WITH_SIGNAL_MS = 60_000

const PING_MS = 25_000
const SILENCE_LIMIT_MS = 70_000
const RETRY_UNAVAILABLE_MS = 60_000
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

export function pollIntervalMs(state: SignalState): number {
  return state === "live"
    ? POLL_WITH_SIGNAL_MS
    : POLL_WITHOUT_SIGNAL_MS
}

// Собственная generation (и всё, что уже видели) pull не триггерит:
// сигнал о собственной публикации приходит и нам самим.
export function shouldPullForGeneration(
  generation: number,
  ownGeneration: number,
  lastSeenGeneration: number
): boolean {
  return Number.isSafeInteger(generation) &&
    generation > ownGeneration &&
    generation > lastSeenGeneration
}

export interface SignalTicket {
  ticket: string
  expiresAt: number
}

export interface SignalSocket {
  send(data: string): void
  close(): void
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
}

export interface SignalOptions {
  // Чужая generation появилась — пора pullRemote.
  onGeneration: (generation: number) => void
  onState?: (state: SignalState) => void
  // Текущая локальная generation: сигнал о ней и старше игнорируем.
  getCurrentGeneration?: () => number
  // Для тестов; по умолчанию — авторизованный POST за билетом.
  fetchTicket?: () => Promise<SignalTicket | null>
  createSocket?: (url: string) => SignalSocket
  socketUrl?: (ticket: string) => string
}

// Билет выдаёт авторизованный POST. 501 (нет binding), 401 и сеть —
// всё это null: сигнал недоступен, живём на polling. Статус облака
// здесь не трогаем: отсутствие signal — не ошибка синхронизации.
export async function fetchSignalTicket(): Promise<SignalTicket | null> {
  const token = currentAccessToken()
  if (!token) return null
  try {
    const response = await fetch("/api/v1/signal/ticket", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json"
      },
      mode: "same-origin",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer"
    })
    if (!response.ok) return null
    const data = await response.json() as {
      ticket?: unknown
      expiresAt?: unknown
    }
    if (typeof data.ticket !== "string" || !data.ticket) return null
    return {
      ticket: data.ticket,
      expiresAt: typeof data.expiresAt === "number"
        ? data.expiresAt
        : Date.now() + 30_000
    }
  } catch {
    return null
  }
}

function defaultSocketUrl(ticket: string): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:"
  return protocol + "//" + location.host +
    "/api/v1/signal/ws?ticket=" + encodeURIComponent(ticket)
}

export class SignalClient {
  state: SignalState = "off"

  private options: SignalOptions
  private socket: SignalSocket | null = null
  private stopped = true
  private failures = 0
  private ownGeneration = 0
  private lastSeenGeneration = 0
  private lastMessageAt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: SignalOptions) {
    this.options = options
  }

  pollIntervalMs(): number {
    return pollIntervalMs(this.state)
  }

  // App сообщает свою generation после публикации; сигнал о ней
  // лишний pull не вызовет, даже если сокет опередил ответ publish.
  noteOwnGeneration(generation: number) {
    if (Number.isSafeInteger(generation)) {
      this.ownGeneration = Math.max(this.ownGeneration, generation)
    }
  }

  start() {
    if (!this.stopped) return
    this.stopped = false
    void this.connect()
  }

  stop() {
    this.stopped = true
    this.clearTimers()
    this.closeSocket()
    this.setState("off")
  }

  // Возвращает true, если сообщение — чужая новая generation.
  handleMessage(data: unknown): boolean {
    this.lastMessageAt = Date.now()
    if (typeof data !== "string" || data === "pong") return false
    let parsed: { type?: unknown; generation?: unknown }
    try {
      parsed = JSON.parse(data) as typeof parsed
    } catch {
      return false
    }
    if (parsed.type !== "generation" ||
        typeof parsed.generation !== "number") {
      return false
    }
    const current = this.options.getCurrentGeneration?.() ?? 0
    const own = Math.max(this.ownGeneration, current)
    if (!shouldPullForGeneration(
      parsed.generation, own, this.lastSeenGeneration)) {
      return false
    }
    this.lastSeenGeneration = parsed.generation
    this.options.onGeneration(parsed.generation)
    return true
  }

  private setState(state: SignalState) {
    if (this.state === state) return
    this.state = state
    this.options.onState?.(state)
  }

  private clearTimers() {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private closeSocket() {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    socket.onopen = null
    socket.onmessage = null
    socket.onclose = null
    socket.onerror = null
    try { socket.close() } catch { /* уже закрыт */ }
  }

  private scheduleReconnect(delayMs: number) {
    if (this.stopped || this.reconnectTimer !== null) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delayMs)
  }

  private async connect() {
    if (this.stopped || this.socket) return
    this.setState("connecting")
    const fetchTicket = this.options.fetchTicket ?? fetchSignalTicket
    let ticket: SignalTicket | null = null
    try {
      ticket = await fetchTicket()
    } catch {
      ticket = null
    }
    if (this.stopped) return
    if (!ticket) {
      // Нет binding (501) или нет доступа: polling 10 с, повтор
      // попытки раз в минуту — вдруг signal включили.
      this.setState("off")
      this.scheduleReconnect(RETRY_UNAVAILABLE_MS)
      return
    }
    const url = (this.options.socketUrl ?? defaultSocketUrl)(ticket.ticket)
    let socket: SignalSocket
    try {
      socket = this.options.createSocket
        ? this.options.createSocket(url)
        : new WebSocket(url) as unknown as SignalSocket
    } catch {
      this.failures++
      this.setState("off")
      this.scheduleReconnect(this.backoff())
      return
    }
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.failures = 0
      this.lastMessageAt = Date.now()
      this.setState("live")
      this.startPing(socket)
    }
    socket.onmessage = event => {
      if (this.socket === socket) this.handleMessage(event.data)
    }
    const drop = () => {
      if (this.socket !== socket) return
      this.socket = null
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer)
        this.pingTimer = null
      }
      this.failures++
      this.setState("off")
      this.scheduleReconnect(this.backoff())
    }
    socket.onclose = drop
    socket.onerror = drop
  }

  private backoff(): number {
    return BACKOFF_MS[Math.min(this.failures - 1, BACKOFF_MS.length - 1)]
      ?? BACKOFF_MS[BACKOFF_MS.length - 1]
  }

  private startPing(socket: SignalSocket) {
    if (this.pingTimer !== null) clearInterval(this.pingTimer)
    this.pingTimer = setInterval(() => {
      if (this.socket !== socket) return
      // Тишина дольше лимита — сокет мёртв, хотя close не пришёл
      // (сон телефона, смена сети): пересобираем.
      if (Date.now() - this.lastMessageAt > SILENCE_LIMIT_MS) {
        this.closeSocket()
        this.failures++
        this.setState("off")
        this.scheduleReconnect(this.backoff())
        return
      }
      try { socket.send("ping") } catch { /* drop придёт сам */ }
    }, PING_MS)
  }
}
