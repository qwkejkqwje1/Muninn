import { rewrapInboxKeyPair } from "./inbox-crypto"
import type { Vault } from "./models"
import { rewrapWidgetKey } from "./widget"

// Полная ротация vaultKey (0.9): ключи виджета задач и sealed inbox
// завёрнуты в vaultKey, поэтому без переобёртки они молча умирали
// при ротации — rewrapWidgetKey/rewrapInboxKeyPair существовали,
// но нигде не вызывались. Сами ключи не меняются: конфиг Pogodel
// и публичный ключ inbox продолжают работать. Обычная смена
// пароля vaultKey не меняет, переобёртка ей не нужна.
export async function rewrapVaultKeys(
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
  vault: Vault
): Promise<Vault> {
  let next = vault
  if (vault.widgetKey) {
    next = {
      ...next,
      widgetKey: await rewrapWidgetKey(
        oldVaultKey, newVaultKey, vault.widgetKey)
    }
  }
  if (vault.inboxKey) {
    next = {
      ...next,
      inboxKey: await rewrapInboxKeyPair(
        oldVaultKey, newVaultKey, vault.inboxKey)
    }
  }
  return next
}
