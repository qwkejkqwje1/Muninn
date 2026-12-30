// 1.0.37 регрессия: origin-гейт клиппера требовал префикс токена
// виджета (mwt_) вместо inbox-токена устройства (mdt_), и сохранение
// вырезки из расширения получало 403 ORIGIN_DENIED при валидном токене.
// @ts-ignore
import worker from "../../worker/index.js"
import { expect, it } from "vitest"

const env = {
  MUNINN_ACCESS_TOKEN: "test-main-key",
  DB: {
    prepare() {
      const s = {
        bind: () => s,
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 0 } })
      }
      return s
    }
  },
  VAULT: {
    put: async () => {},
    get: async () => null,
    delete: async () => {}
  }
}

async function call(path: string, init: RequestInit) {
  return worker.fetch(new Request("https://x" + path, init), env, {})
}

it("клиппер с mdt_-токеном проходит origin-гейт на POST /inbox", async () => {
  const res = await call("/api/v1/inbox", {
    method: "POST",
    headers: {
      Origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      Authorization: "Bearer mdt_fake-token",
      "Content-Type": "application/json"
    },
    body: "{}"
  })
  // Фейковый токен умирает на авторизации (401), а не на origin-гейте.
  expect(res.status).toBe(401)
})

it("клиппер с mdt_-токеном проходит origin-гейт на GET /clipper/targets", async () => {
  const res = await call("/api/v1/clipper/targets", {
    headers: {
      Origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      Authorization: "Bearer mdt_fake-token"
    }
  })
  expect(res.status).toBe(401)
})

it("чужой origin по-прежнему получает 403 ORIGIN_DENIED", async () => {
  const res = await call("/api/v1/inbox", {
    method: "POST",
    headers: {
      Origin: "https://evil.example",
      Authorization: "Bearer mdt_fake-token",
      "Content-Type": "application/json"
    },
    body: "{}"
  })
  expect(res.status).toBe(403)
  expect((await res.json()).code).toBe("ORIGIN_DENIED")
})
