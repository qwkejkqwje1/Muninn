// 1.0.7: отзыв доступа не блокируется beforeunload открытого
// редактора (аудит 1.0.6: при «Отмене» оставалась скрытая
// вкладка с расшифрованными данными в памяти).
import { afterEach, expect, it, vi } from "vitest"
import {
  disconnectCloud, getHead2, isAccessRevokedClosing, primeCloudToken
} from "../core/cloud-client"
import { shouldBlockLeave } from "./use-leave-guard"

afterEach(() => {
  disconnectCloud()
  vi.restoreAllMocks()
})

it("черновик блокирует уход, отзыв доступа — нет", async () => {
  vi.stubGlobal("window", globalThis)
  primeCloudToken("device-token-guard")
  expect(isAccessRevokedClosing()).toBe(false)
  expect(shouldBlockLeave({ id: "note" }, false)).toBe(true)
  expect(shouldBlockLeave(null, true)).toBe(true)
  expect(shouldBlockLeave(null, false)).toBe(false)

  vi.stubGlobal("fetch", vi.fn(async () =>
    new Response(JSON.stringify({ ok: false, code: "UNAUTHORIZED" }),
      { status: 401, headers: { "Content-Type": "application/json" } })))
  await expect(getHead2()).rejects.toMatchObject({ status: 401 })
  expect(isAccessRevokedClosing()).toBe(true)
  // Открытый редактор и идущая запись больше не держат вкладку.
  expect(shouldBlockLeave({ id: "note" }, true)).toBe(false)
  // disconnectCloud перед reload флаг не сбрасывает.
  disconnectCloud()
  expect(shouldBlockLeave({ id: "note" }, false)).toBe(false)
  // Новое подключение флаг снимает.
  primeCloudToken("fresh-token-guard")
  expect(isAccessRevokedClosing()).toBe(false)
  expect(shouldBlockLeave({ id: "note" }, false)).toBe(true)
})
