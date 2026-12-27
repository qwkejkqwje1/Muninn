import { afterEach, expect, it, vi } from "vitest"
import {
  disconnectCloud, getHead2, primeCloudToken
} from "./cloud-client"
import { appendClipText } from "./clip"

// 1.0.2: отозванное устройство после первого 401 перестаёт
// опрашивать сервер тем же токеном (иначе 20 отказов за ~3 минуты
// доводят весь IP до 429). Новый токен блокировку снимает.
afterEach(() => {
  disconnectCloud()
  vi.restoreAllMocks()
})

it("после 401 тот же токен в сеть не ходит, новый — ходит", async () => {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({
      ok: false, code: "UNAUTHORIZED", message: "Нет доступа к серверу."
    }), { status: 401, headers: { "Content-Type": "application/json" } }))
  vi.stubGlobal("fetch", fetchMock)
  vi.stubGlobal("window", globalThis)

  primeCloudToken("revoked-device-token")
  await expect(getHead2()).rejects.toMatchObject({
    code: "ACCESS_REVOKED", status: 401
  })
  expect(fetchMock).toHaveBeenCalledTimes(1)

  // Повторные опросы — локальный отказ без сети.
  await expect(getHead2()).rejects.toMatchObject({
    code: "ACCESS_REVOKED"
  })
  await expect(getHead2()).rejects.toThrow(/отозван/)
  expect(fetchMock).toHaveBeenCalledTimes(1)

  // Переподключение другим токеном снова идёт на сервер.
  primeCloudToken("fresh-main-key")
  await expect(getHead2()).rejects.toMatchObject({
    code: "ACCESS_REVOKED"
  })
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it("клиппер дописывает вырезку, а не затирает набранное", () => {
  expect(appendClipText("", "вырезка")).toBe("вырезка")
  expect(appendClipText("набрано", "вырезка"))
    .toBe("набрано\nвырезка")
  expect(appendClipText("набрано\n\n", "вырезка"))
    .toBe("набрано\nвырезка")
  expect(appendClipText("набрано", "  ")).toBe("набрано")
})
