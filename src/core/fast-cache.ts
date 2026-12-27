import { openDB, type IDBPDatabase } from "idb"
import type { Envelope, V2State } from "./crypto"
import { decryptObject, encryptObject } from "./vault-v2"
import type { Vault } from "./models"
import { cachedObjectIds } from "./object-cache"

// Зашифрованный локальный снимок последнего состояния хранилища
// для мгновенного запуска доверенного устройства (<150 мс) без
// ожидания сети. Шифруется тем же неизвлекаемым AES-GCM ключом
// хранилища (открытый текст на диск не попадает).

const DB_NAME = "muninn-fast-cache"
const STORE = "snapshots"
const KEY = "latest"
const KIND = "fast-cache"

export interface FastSnapshot {
  header: Envelope
  // 1.0.7: хэш серверных байтов заголовка на момент загрузки
  // сессии — CAS смены пароля после мгновенного старта. Старые
  // снимки без поля: сверка по обёрткам перед записью.
  headerDigest?: string
  vault: Vault
  v2: V2State
  savedAt: number
}

let dbPromise: Promise<IDBPDatabase> | null = null

function hasIDB(): boolean {
  return typeof indexedDB !== "undefined"
}

function getDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE)
        }
      }
    })
  }
  return dbPromise
}

const enc = new TextEncoder()
const dec = new TextDecoder("utf-8", { fatal: true })

export async function saveFastSnapshot(
  key: CryptoKey,
  snapshot: FastSnapshot
): Promise<void> {
  if (!hasIDB()) return
  // Не блокируем отрисовку сериализацией всего хранилища.
  await new Promise(r => setTimeout(r, 0))
  try {
    // Без оригиналов и без миниатюр, которые уже лежат в object-cache:
    // они догрузятся оттуда по мере показа и без сети. Остальные
    // миниатюры остаются в снимке, чтобы не пропасть офлайн.
    const cached = await cachedObjectIds()
    const lean: FastSnapshot = {
      ...snapshot,
      vault: {
        ...snapshot.vault,
        notes: snapshot.vault.notes.map(n => ({
          ...n,
          images: n.images.map(i => ({
            ...i,
            data: undefined,
            thumb: i.thumbObjectId && cached.has(i.thumbObjectId)
              ? undefined : i.thumb
          }))
        }))
      }
    }
    const cipher = await encryptObject(
      key,
      snapshot.header.vaultId,
      KIND,
      enc.encode(JSON.stringify(lean))
    )
    const db = await getDb()
    await db.put(STORE, { vaultId: snapshot.header.vaultId, cipher }, KEY)
  } catch {
    // Кэш best-effort: при нехватке квоты просто пропустим.
  }
}

export async function loadFastSnapshot(
  key: CryptoKey,
  vaultId: string
): Promise<FastSnapshot | null> {
  if (!hasIDB()) return null
  try {
    const db = await getDb()
    const record = await db.get(STORE, KEY)
    if (!record || record.vaultId !== vaultId || !(record.cipher instanceof Uint8Array)) {
      return null
    }
    const plain = await decryptObject(key, vaultId, KIND, record.cipher)
    const parsed = JSON.parse(dec.decode(plain)) as FastSnapshot
    if (!parsed?.vault?.id || parsed.vault.id !== vaultId || !parsed.v2) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

export async function clearFastSnapshot(): Promise<void> {
  if (!hasIDB()) return
  try {
    const db = await getDb()
    await db.delete(STORE, KEY)
  } catch {
    // ignore
  }
}
