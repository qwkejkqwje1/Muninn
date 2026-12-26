import { describe, expect, it, vi } from "vitest"
import worker from "./index.js"

// Cloudflare Workers API, которого нет в Node.
if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value: (a, b) => new Uint8Array(a).join() === new Uint8Array(b).join()
  })
}
const TOKEN = "t".repeat(48)

const call = (env, items) => worker.fetch(new Request(
  "https://x.test/api/v1/mirror/sync", {
    method: "POST", headers: { Authorization: "Bearer " + TOKEN },
    body: JSON.stringify({ items })
  }), env, {})

describe("догон зеркала: лимит пачки", () => {
  it("6 объектов укладываются в 50 подзапросов, 7 отклоняются", async () => {
    let subrequests = 0
    const items = Array.from({ length: 6 }, (_, i) => ({ id: "o" + i }))
    const sha = Array.from(new Uint8Array(await crypto.subtle.digest(
      "SHA-256", new Uint8Array([1]))), b => b.toString(16).padStart(2, "0"))
      .join("")
    const env = {
      MUNINN_ACCESS_TOKEN: TOKEN, BLOB_MIRROR: "webdav",
      WEBDAV_URL: "https://dav.test/root", WEBDAV_USER: "u",
      WEBDAV_PASSWORD: "p",
      VAULT: { get: async () => { subrequests++; return new Uint8Array([1]).buffer } },
      DB: { prepare: () => ({ bind: () => ({ all: async () => {
        subrequests++
        return { results: items.map(i => (
          { object_id: i.id, kind: "note", content_sha256: sha })) }
      } }) }) }
    }
    vi.stubGlobal("fetch", async (url, init) => {
      subrequests++
      return new Response(null, { status: init.method === "HEAD" ? 404 : 201 })
    })
    try {
      const ok = await call(env, items)
      expect(await ok.json()).toMatchObject({ copied: 6, failed: 0 })
      expect(subrequests).toBeLessThanOrEqual(50)
      expect((await call(env, [...items, { id: "o7" }])).status).toBe(400)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
