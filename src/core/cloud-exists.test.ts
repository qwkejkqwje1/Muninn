import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { checkObjectsExist, disconnectCloud, primeCloudToken } from "./cloud-client"

const reply = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { "Content-Type": "application/json" }
})

beforeEach(() => {
  vi.stubGlobal("window", globalThis)
  primeCloudToken("t".repeat(48))
})

afterEach(() => {
  disconnectCloud()
  vi.unstubAllGlobals()
})

describe("checkObjectsExist и порционная проверка", () => {
  it("дозапрашивает remaining", async () => {
    const sent: string[][] = []
    vi.stubGlobal("fetch", vi.fn(async (_: string, init: RequestInit) => {
      const { ids } = JSON.parse(String(init.body))
      sent.push(ids)
      return reply({ present: ids.slice(0, 2), remaining: ids.slice(2) })
    }))
    const present = await checkObjectsExist(["a", "b", "c", "d", "e"])
    expect([...present]).toEqual(["a", "b", "c", "d", "e"])
    expect(sent.map(s => s.length)).toEqual([5, 3, 1])
  })

  it("не зацикливается, если остаток не убывает", async () => {
    const fetcher = vi.fn(async () =>
      reply({ present: [], remaining: ["a", "b"] }))
    vi.stubGlobal("fetch", fetcher)
    expect((await checkObjectsExist(["a", "b"])).size).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
