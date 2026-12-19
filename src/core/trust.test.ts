import "fake-indexeddb/auto"
import { describe, expect, it, vi } from "vitest"

vi.mock("./cloud-client", () => ({
  requestTrust: vi.fn(async () => ({
    token: "mdt_" + "a".repeat(43), expiresAt: Date.now() + 1000
  }))
}))

import { clearTrust, loadTrust, rememberDevice, saveTrust } from "./trust"
import { createVault } from "./crypto"

describe("доверенное устройство", () => {
  it("ключ хранилища неизвлекаемый — иначе доверие не сохраняется", async () => {
    const { session } = await createVault("правильный длинный пароль 1")
    expect(session.key.extractable).toBe(false)
    await expect(crypto.subtle.exportKey("raw", session.key)).rejects.toThrow()
  })

  it("запоминает устройство и возвращает рабочий ключ", async () => {
    await clearTrust()
    expect(await loadTrust()).toBeNull()

    const { session } = await createVault("правильный длинный пароль 1")
    expect(await rememberDevice(session)).toBe(true)

    const record = await loadTrust()
    expect(record?.vaultId).toBe(session.vault.id)
    expect(record?.token).toMatch(/^mdt_/)

    // сохранённый ключ по-прежнему шифрует и расшифровывает
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, record!.key, new TextEncoder().encode("привет"))
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv }, session.key, cipher)
    expect(new TextDecoder().decode(plain)).toBe("привет")
  })

  it("«выйти» стирает доверие", async () => {
    const { session } = await createVault("правильный длинный пароль 1")
    await rememberDevice(session)
    await clearTrust()
    expect(await loadTrust()).toBeNull()
  })

  it("повреждённая запись не считается доверием", async () => {
    await saveTrust({ deviceId: "x", token: "mdt_x", key: null as never,
      vaultId: "v", issuedAt: 1 })
    expect(await loadTrust()).toBeNull()
  })
})
