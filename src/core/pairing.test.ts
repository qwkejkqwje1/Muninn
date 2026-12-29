import { describe, expect, it } from "vitest"
import {
  b64url,
  createPairingClaimKeys,
  openPairingPayload,
  pairingFingerprint,
  pairingQrText,
  parsePairingCode,
  sealPairingPayload,
  sha256Hex
} from "./pairing"
import {
  createVault,
  exportVaultKeyForPairing
} from "./crypto"

const PAIRING = "11111111-1111-4111-8111-111111111111"
const VAULT = "22222222-2222-4222-8222-222222222222"
const DEVICE = "33333333-3333-4333-8333-333333333333"

describe("крипта QR-сопряжения", () => {
  it("код из QR-ссылки и ручного ввода разбирается одинаково", () => {
    const code = "A".repeat(43)
    const link = pairingQrText("https://muninn.example/", PAIRING, code)
    expect(link).toBe(
      "https://muninn.example/#pair=" + PAIRING + "." + code)
    expect(parsePairingCode(link)).toEqual({ id: PAIRING, code })
    expect(parsePairingCode(PAIRING + "." + code))
      .toEqual({ id: PAIRING, code })
    expect(parsePairingCode("мусор")).toBeNull()
    expect(parsePairingCode(PAIRING + ".короткий")).toBeNull()
  })

  it("пакет открывается только эфемерным ключом нового устройства", async () => {
    const claim = await createPairingClaimKeys()
    const rawVaultKey = crypto.getRandomValues(new Uint8Array(32))
    const sealed = await sealPairingPayload({
      pairingId: PAIRING,
      vaultId: VAULT,
      deviceId: DEVICE,
      claimPublicKey: claim.publicKey,
      rawVaultKey
    })
    // Ни ключ хранилища, ни токен не светятся в шифротексте.
    expect(sealed.payload).not.toContain(b64url(rawVaultKey))
    expect(sealed.payload).not.toContain("mdt_")
    expect(sealed.tokenHash).toMatch(/^[0-9a-f]{64}$/)

    const opened = await openPairingPayload({
      pairingId: PAIRING,
      vaultId: VAULT,
      deviceId: DEVICE,
      privateKey: claim.privateKey,
      payload: sealed.payload
    })
    expect(opened.token).toMatch(/^mdt_[A-Za-z0-9_-]{43}$/)
    expect(await sha256Hex(opened.token)).toBe(sealed.tokenHash)
    expect(opened.key.extractable).toBe(false)

    // Ключ из пакета реально тот же: шифруем им, расшифровываем сырым.
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const cipher = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource },
      opened.key, new TextEncoder().encode("секрет") as BufferSource)
    const rawKey = await crypto.subtle.importKey(
      "raw", rawVaultKey as BufferSource, "AES-GCM", false, ["decrypt"])
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource }, rawKey, cipher)
    expect(new TextDecoder().decode(plain)).toBe("секрет")

    // Чужое устройство и чужое хранилище пакет не открывают (AAD).
    const stranger = await createPairingClaimKeys()
    await expect(openPairingPayload({
      pairingId: PAIRING, vaultId: VAULT, deviceId: DEVICE,
      privateKey: stranger.privateKey, payload: sealed.payload
    })).rejects.toThrow()
    await expect(openPairingPayload({
      pairingId: PAIRING,
      vaultId: "44444444-4444-4444-8444-444444444444",
      deviceId: DEVICE,
      privateKey: claim.privateKey, payload: sealed.payload
    })).rejects.toThrow()
  })

  it("отпечаток стабилен и различает ключи", async () => {
    const a = await createPairingClaimKeys()
    const b = await createPairingClaimKeys()
    expect(await pairingFingerprint(a.publicKey))
      .toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/)
    expect(await pairingFingerprint(a.publicKey))
      .toBe(await pairingFingerprint(a.publicKey))
    expect(await pairingFingerprint(a.publicKey))
      .not.toBe(await pairingFingerprint(b.publicKey))
  })

  it("сырой ключ отдаётся только после верного мастер-пароля", async () => {
    const { session } = await createVault(
      "правильный-пароль-123", "PBKDF2-SHA256")
    const raw = await exportVaultKeyForPairing(
      session.envelope, "правильный-пароль-123")
    expect(raw.length).toBe(32)
    raw.fill(0)
    await expect(exportVaultKeyForPairing(
      session.envelope, "неверный-пароль-123")).rejects.toThrow()
  })
})
