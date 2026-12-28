import {
  generateInboxKeyPair, rewrapInboxKeyPair
} from "./inbox-crypto"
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

// 1.0.15: ротация с отзывом (подозрение на взлом) меняет сами
// ключи виджета и sealed inbox, а не только обёртку:
// скомпрометированное устройство могло развернуть их старым
// vaultKey. Ключ виджета удаляется (подключение заново выпустит
// новый), пара inbox генерируется заново (букмарклет/скрипты
// нужно настроить заново — UI предупреждает до ротации).
// Обычная ротация без отзыва сохраняет совместимость выше.
export async function rotateVaultKeys(
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
  vault: Vault,
  revokeAccess: boolean
): Promise<Vault> {
  if (!revokeAccess) {
    return rewrapVaultKeys(oldVaultKey, newVaultKey, vault)
  }
  let next: Vault = {
    ...vault,
    widgetKey: undefined,
    widgetCommands: undefined
  }
  if (vault.inboxKey) {
    next = {
      ...next,
      inboxKey: await generateInboxKeyPair(newVaultKey)
    }
  }
  return next
}
