import { describe, expect, it } from "vitest"
import {
  generateInboxKeyPair, sealInboxPayload, unsealInboxPayload
} from "./inbox-crypto"
import { emptyVault } from "./models"
import { rewrapVaultKeys, rotateVaultKeys } from "./rotation-keys"
import {
  decryptWidgetFeed, encryptWidgetFeed, generateWidgetKey,
  unwrapWidgetKey
} from "./widget"

async function randomVaultKey() {
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}

describe("ротация vaultKey: виджет и sealed inbox не умирают", () => {
  it("переоборачивает widgetKey и inboxKey под новый ключ", async () => {
    const oldKey = await randomVaultKey()
    const newKey = await randomVaultKey()
    const { widgetKey, raw } = await generateWidgetKey(oldKey)
    const inboxKey = await generateInboxKeyPair(oldKey)
    const vault = { ...emptyVault(), widgetKey, inboxKey }

    const rotated = await rewrapVaultKeys(oldKey, newKey, vault)

    // Ключ виджета тот же: старый конфиг Pogodel расшифровывает фид,
    // а завёрнутая копия открывается только новым vaultKey.
    expect(rotated.widgetKey).not.toEqual(widgetKey)
    const rawAfter = await unwrapWidgetKey(newKey, rotated.widgetKey!)
    expect([...rawAfter]).toEqual([...raw])
    await expect(unwrapWidgetKey(oldKey, rotated.widgetKey!))
      .rejects.toThrow()
    const payload = await encryptWidgetFeed(raw, {
      generatedAt: 1, tasks: []
    })
    expect(await decryptWidgetFeed(rawAfter, payload))
      .toEqual({ generatedAt: 1, tasks: [] })

    // Публичный ключ inbox не меняется, приватный открывается
    // новым vaultKey и не открывается старым.
    expect(rotated.inboxKey!.publicPem).toBe(inboxKey.publicPem)
    const sealed = await sealInboxPayload(inboxKey.publicPem, {
      body: "после ротации", kind: "task"
    })
    expect(await unsealInboxPayload(newKey, rotated.inboxKey!, sealed))
      .toEqual({ body: "после ротации", kind: "task" })
    await expect(unsealInboxPayload(oldKey, rotated.inboxKey!, sealed))
      .rejects.toThrow()
  })

  it("с отзывом ключи виджета и inbox меняются (1.0.15)", async () => {
    const oldKey = await randomVaultKey()
    const newKey = await randomVaultKey()
    const { widgetKey } = await generateWidgetKey(oldKey)
    const inboxKey = await generateInboxKeyPair(oldKey)
    const vault = {
      ...emptyVault(), widgetKey, inboxKey,
      widgetCommands: ["cmd-1"]
    }
    const rotated = await rotateVaultKeys(
      oldKey, newKey, vault, true)
    expect(rotated.widgetKey).toBeUndefined()
    expect(rotated.widgetCommands).toBeUndefined()
    expect(rotated.inboxKey!.publicPem).not.toBe(inboxKey.publicPem)
    // Новая пара работает под новым ключом, старая запечатанная
    // запись новым ключом/парой не открывается.
    const sealedNew = await sealInboxPayload(
      rotated.inboxKey!.publicPem, { body: "новая", kind: "task" })
    expect(await unsealInboxPayload(
      newKey, rotated.inboxKey!, sealedNew))
      .toEqual({ body: "новая", kind: "task" })
    const sealedOld = await sealInboxPayload(
      inboxKey.publicPem, { body: "старая", kind: "task" })
    await expect(unsealInboxPayload(
      newKey, rotated.inboxKey!, sealedOld)).rejects.toThrow()
  })

  it("без ключей возвращает хранилище как есть", async () => {
    const oldKey = await randomVaultKey()
    const newKey = await randomVaultKey()
    const vault = emptyVault()
    expect(await rewrapVaultKeys(oldKey, newKey, vault)).toBe(vault)
  })
})
