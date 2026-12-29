import { openDB, type IDBPDatabase } from "idb"

// Локальный кэш зашифрованных объектов v2 (только шифротекст Uint8Array).
// Объекты note и attachment в Muninn v2 неизменяемы по objectId, поэтому
// повторное открытие хранилища не тратит сотни HTTP-запросов на уже
// скачанные заметки и миниатюры. Открытый текст на диск не пишется.

const DB_NAME = "muninn-obj-cache"
const STORE = "objects"
const MAX_ENTRIES = 20000
let puts = 0

let dbPromise: Promise<IDBPDatabase> | null = null

function hasIndexedDB(): boolean {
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

export async function getCachedObject(
  objectId: string
): Promise<Uint8Array | null> {
  if (!hasIndexedDB()) return null
  try {
    const db = await getDb()
    const raw = await db.get(STORE, objectId)
    if (raw instanceof Uint8Array) return raw
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
    return null
  } catch {
    return null
  }
}

export async function getCachedObjects(
  objectIds: string[]
): Promise<Map<string, Uint8Array>> {
  const found = new Map<string, Uint8Array>()
  if (!hasIndexedDB() || !objectIds.length) return found
  try {
    const tx = (await getDb()).transaction(STORE, "readonly")
    await Promise.all(objectIds.map(async id => {
      const raw = await tx.store.get(id)
      if (raw instanceof Uint8Array) found.set(id, raw)
      else if (raw instanceof ArrayBuffer) found.set(id, new Uint8Array(raw))
    }))
    await tx.done
  } catch {
    // недостающее скачается по одному
  }
  return found
}

export async function cachedObjectIds(): Promise<Set<string>> {
  if (!hasIndexedDB()) return new Set()
  try {
    const keys = await (await getDb()).getAllKeys(STORE)
    return new Set(keys.map(String))
  } catch {
    return new Set()
  }
}

export async function putCachedObject(
  objectId: string,
  bytes: Uint8Array
): Promise<void> {
  // Крупные оригиналы не кэшируем, общее число записей ограничено.
  if (!hasIndexedDB() || bytes.byteLength > 256 * 1024) return
  try {
    const db = await getDb()
    await db.put(STORE, bytes, objectId)
    if (++puts % 200 === 0) {
      const keys = await db.getAllKeys(STORE)
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) {
        await db.delete(STORE, key)
      }
    }
  } catch {
    // Кэш — best-effort: при переполнении квоты работаем напрямую с сетью.
  }
}

export async function deleteCachedObject(objectId: string): Promise<void> {
  if (!hasIndexedDB()) return
  try {
    const db = await getDb()
    await db.delete(STORE, objectId)
  } catch {
    // ignore
  }
}

/**
 * Удаляет из локального кэша устаревшие objectId, которых больше нет
 * в текущем манифесте, и ограничивает размер кэша.
 */
export async function pruneObjectCache(keepIds: Set<string>): Promise<void> {
  if (!hasIndexedDB()) return
  try {
    const db = await getDb()
    const keys = await db.getAllKeys(STORE)
    const tx = db.transaction(STORE, "readwrite")
    let kept = 0
    for (const key of keys) {
      const id = String(key)
      if (!keepIds.has(id) || kept >= MAX_ENTRIES) {
        void tx.store.delete(key)
      } else {
        kept++
      }
    }
    await tx.done
  } catch {
    // ignore
  }
}

export async function clearObjectCache(): Promise<void> {
  if (!hasIndexedDB()) return
  try {
    await (await getDb()).clear(STORE)
  } catch {
    // ignore
  }
}

// Расшифровать объект из кэша шифротекста с одним перечитыванием
// из сети: битые/обрезанные байты в кэше не должны давать вечную
// ошибку (манифест и заметки так уже перечитывались, вложения и
// миниатюры — нет). fetchBytes обычно getObject: первый вызов
// может отдать кэш, после deleteCachedObject второй идёт в сеть
// и кладёт свежие байты обратно в кэш. Сбой самой загрузки
// (сеть, 404) пробрасывается как есть, без повтора.
export async function decryptCachedBlob<T>(
  objectId: string,
  fetchBytes: () => Promise<Uint8Array>,
  decrypt: (bytes: Uint8Array) => Promise<T>
): Promise<T> {
  const bytes = await fetchBytes()
  try {
    return await decrypt(bytes)
  } catch (error) {
    await deleteCachedObject(objectId).catch(() => {})
    const fresh = await fetchBytes().catch(() => null)
    if (!fresh) throw error
    return decrypt(fresh)
  }
}
