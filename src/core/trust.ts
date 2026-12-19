import { openDB, type IDBPDatabase } from "idb"

import type { Session } from "./crypto"
import { deviceIdentity } from "./devices"
import { requestTrust } from "./cloud-client"

// Доверенное устройство: вход без ввода данных.
//
// Что хранится в этом браузере:
//   • токен устройства — отзываемый, серверу известен только его хэш;
//   • ключ хранилища как неизвлекаемый CryptoKey: скрипты страницы
//     могут им пользоваться, но байты ключа прочитать нельзя.
// Мастер-пароль и серверный ключ доступа не сохраняются никогда.
//
// Цена удобства честно: кто получил разблокированный браузер этого
// профиля, получает и хранилище. Защита — отзыв устройства из списка
// на другом устройстве и «Выйти с этого устройства».

export interface TrustRecord {
  deviceId: string
  token: string
  key: CryptoKey
  vaultId: string
  issuedAt: number
}

const DB_NAME = "muninn-trust"
const STORE = "trust"
const RECORD = "device"

let dbPromise: Promise<IDBPDatabase> | null = null

function db() {
  dbPromise ??= openDB(DB_NAME, 1, {
    upgrade(database) {
      database.createObjectStore(STORE)
    }
  })
  return dbPromise
}

export async function loadTrust(): Promise<TrustRecord | null> {
  try {
    const record = await (await db()).get(STORE, RECORD)
    if (
      record &&
      typeof record.token === "string" &&
      typeof record.vaultId === "string" &&
      record.key instanceof CryptoKey
    ) {
      return record as TrustRecord
    }
  } catch {
    // Нет IndexedDB (приватный режим): устройство просто не доверенное.
  }
  return null
}

export async function saveTrust(record: TrustRecord): Promise<void> {
  await (await db()).put(STORE, record, RECORD)
}

export async function clearTrust(): Promise<void> {
  try {
    await (await db()).delete(STORE, RECORD)
  } catch {
    // Нечего очищать.
  }
}

// Запомнить это устройство после полного входа. Возвращает false,
// если сервер или браузер отказали; вход при этом не страдает.
export async function rememberDevice(session: Session): Promise<boolean> {
  try {
    if (session.key.extractable) return false
    const identity = deviceIdentity()
    const issued = await requestTrust(identity.id, identity.name, "full")
    await saveTrust({
      deviceId: identity.id,
      token: issued.token,
      key: session.key,
      vaultId: session.vault.id,
      issuedAt: Date.now()
    })
    return true
  } catch {
    return false
  }
}
