import { describe, expect, it, vi } from "vitest"
import {
  POLL_WITH_SIGNAL_MS,
  POLL_WITHOUT_SIGNAL_MS,
  SignalClient,
  pollIntervalMs,
  shouldPullForGeneration,
  type SignalSocket
} from "./signal"

class FakeSocket implements SignalSocket {
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.closed = true
  }

  open() {
    this.onopen?.()
  }

  message(data: string) {
    this.onmessage?.({ data })
  }

  drop() {
    this.onclose?.()
  }
}

function makeClient(overrides: {
  ticket?: { ticket: string; expiresAt: number } | null
  currentGeneration?: number
} = {}) {
  const sockets: FakeSocket[] = []
  const urls: string[] = []
  const generations: number[] = []
  const client = new SignalClient({
    onGeneration: generation => generations.push(generation),
    getCurrentGeneration: () => overrides.currentGeneration ?? 0,
    fetchTicket: async () =>
      overrides.ticket === undefined
        ? { ticket: "t".repeat(43), expiresAt: Date.now() + 30_000 }
        : overrides.ticket,
    createSocket: url => {
      urls.push(url)
      const socket = new FakeSocket()
      sockets.push(socket)
      return socket
    },
    socketUrl: ticket => "wss://muninn.test/api/v1/signal/ws?ticket=" + ticket
  })
  return { client, sockets, urls, generations }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

describe("pollIntervalMs", () => {
  it("без канала 10 с, с живым сокетом 60 с", () => {
    expect(pollIntervalMs("off")).toBe(POLL_WITHOUT_SIGNAL_MS)
    expect(pollIntervalMs("connecting")).toBe(POLL_WITHOUT_SIGNAL_MS)
    expect(pollIntervalMs("live")).toBe(POLL_WITH_SIGNAL_MS)
    expect(POLL_WITHOUT_SIGNAL_MS).toBe(10_000)
    expect(POLL_WITH_SIGNAL_MS).toBe(60_000)
  })
})

describe("shouldPullForGeneration", () => {
  it("чужая новая generation — pull", () => {
    expect(shouldPullForGeneration(11, 10, 10)).toBe(true)
  })

  it("собственная и уже виденная — без pull", () => {
    expect(shouldPullForGeneration(10, 10, 0)).toBe(false)
    expect(shouldPullForGeneration(9, 10, 0)).toBe(false)
    expect(shouldPullForGeneration(11, 10, 11)).toBe(false)
  })
})

describe("SignalClient", () => {
  it("подключается с билетом в URL, живой сокет — polling 60 с", async () => {
    const { client, sockets, urls } = makeClient()
    client.start()
    await tick()
    expect(urls).toEqual([
      "wss://muninn.test/api/v1/signal/ws?ticket=" + "t".repeat(43)
    ])
    expect(client.state).toBe("connecting")
    expect(client.pollIntervalMs()).toBe(10_000)
    sockets[0].open()
    expect(client.state).toBe("live")
    expect(client.pollIntervalMs()).toBe(60_000)
    client.stop()
    expect(sockets[0].closed).toBe(true)
    expect(client.state).toBe("off")
  })

  it("чужая generation дёргает onGeneration, своя и повтор — нет", async () => {
    const { client, sockets, generations } =
      makeClient({ currentGeneration: 10 })
    client.start()
    await tick()
    sockets[0].open()
    sockets[0].message(JSON.stringify({ type: "generation", generation: 10 }))
    sockets[0].message(JSON.stringify({ type: "generation", generation: 11 }))
    sockets[0].message(JSON.stringify({ type: "generation", generation: 11 }))
    sockets[0].message("pong")
    sockets[0].message("мусор")
    expect(generations).toEqual([11])
    client.stop()
  })

  it("noteOwnGeneration глушит сигнал о собственной публикации", async () => {
    const { client, sockets, generations } =
      makeClient({ currentGeneration: 10 })
    client.start()
    await tick()
    sockets[0].open()
    client.noteOwnGeneration(12)
    sockets[0].message(JSON.stringify({ type: "generation", generation: 12 }))
    sockets[0].message(JSON.stringify({ type: "generation", generation: 13 }))
    expect(generations).toEqual([13])
    client.stop()
  })

  it("нет билета (501): off, polling 10 с, повтор через минуту", async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      const client = new SignalClient({
        onGeneration: () => {},
        fetchTicket: async () => {
          calls++
          return null
        }
      })
      client.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(client.state).toBe("off")
      expect(client.pollIntervalMs()).toBe(10_000)
      expect(calls).toBe(1)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(calls).toBe(2)
      client.stop()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(calls).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it("обрыв сокета: off и переподключение с новым билетом", async () => {
    vi.useFakeTimers()
    try {
      const { client, sockets } = makeClient()
      client.start()
      await vi.advanceTimersByTimeAsync(0)
      sockets[0].open()
      expect(client.state).toBe("live")
      sockets[0].drop()
      expect(client.state).toBe("off")
      expect(client.pollIntervalMs()).toBe(10_000)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(sockets.length).toBe(2)
      sockets[1].open()
      expect(client.state).toBe("live")
      client.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
