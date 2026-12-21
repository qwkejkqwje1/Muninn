import { describe, expect, it } from "vitest"
import {
  SEALED_PREFIX,
  generateInboxKeyPair,
  sealInboxPayload,
  unsealInboxPayload
} from "./inbox-crypto"

async function randomVaultKey() {
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )
}

describe("Zero-Knowledge Sealed-Box Inbox (RSA-OAEP + AES-256-GCM)", () => {
  it("seals with public PEM and unseals only with the matching vaultKey", async () => {
    const vaultKey = await randomVaultKey()
    const wrongVaultKey = await randomVaultKey()
    const pair = await generateInboxKeyPair(vaultKey)

    expect(pair.publicPem).toContain("-----BEGIN PUBLIC KEY-----")

    const sealed = await sealInboxPayload(pair.publicPem, {
      title: "Идея из браузера",
      body: "Секретный текст вырезки https://example.com",
      folder: "Входящие",
      tags: ["идеи", "веб"],
      kind: "note"
    })
    expect(sealed.startsWith(SEALED_PREFIX)).toBe(true)
    expect(sealed).not.toContain("Секретный")

    const opened = await unsealInboxPayload(vaultKey, pair, sealed)
    expect(opened).toEqual({
      title: "Идея из браузера",
      body: "Секретный текст вырезки https://example.com",
      folder: "Входящие",
      tags: ["идеи", "веб"],
      kind: "note"
    })

    await expect(
      unsealInboxPayload(wrongVaultKey, pair, sealed)
    ).rejects.toThrow()
  })
})
