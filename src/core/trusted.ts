// Доверенное устройство: после полного входа (ключ доступа +
// мастер-пароль) и явного согласия устройство хранит оба секрета
// зашифрованными неизвлекаемым ключом браузера (IndexedDB).
// Срок доверия 30 дней. «Забыть устройство» стирает запись.
// Цена честно: украденное разблокированное устройство открывает
// хранилище; смягчение — автоблокировка и срок доверия.

const DB = "muninn-trusted"
const STORE = "kv"
const DAYS = 30

interface TrustedData {
  token: string
  password: string
  expires: number
}

let memory: TrustedData | null = null

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function idb<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = run(tx.objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    tx.oncomplete = () => db.close()
  })
}

async function deviceKey(create = false): Promise<CryptoKey | null> {
  const existing = await idb<CryptoKey | undefined>(
    "readonly", s => s.get("key"))
  if (existing) return existing
  if (!create) return null
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  await idb("readwrite", s => s.put(key, "key"))
  return key
}

export async function saveTrusted(
  token: string, password: string
): Promise<void> {
  const key = await deviceKey(true)
  if (!key) return
  const data: TrustedData = {
    token, password,
    expires: Date.now() + DAYS * 24 * 3600 * 1000
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv }, key,
    new TextEncoder().encode(JSON.stringify(data)))
  await idb("readwrite", s => s.put({ iv, cipher }, "data"))
  memory = data
}

export async function loadTrusted(): Promise<TrustedData | null> {
  if (sessionStorage.getItem("muninn.skipTrusted")) return null
  try {
    const key = await deviceKey()
    if (!key) return null
    const saved = await idb<{ iv: Uint8Array; cipher: ArrayBuffer } | undefined>(
      "readonly", s => s.get("data"))
    if (!saved) return null
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: saved.iv as BufferSource }, key, saved.cipher)
    const data = JSON.parse(
      new TextDecoder().decode(plain)) as TrustedData
    if (data.expires < Date.now()) {
      await forgetTrusted()
      return null
    }
    memory = data
    return data
  } catch {
    return null
  }
}

export function trustedPassword(): string | null {
  return memory?.password ?? null
}

export async function forgetTrusted(): Promise<void> {
  memory = null
  try {
    await idb("readwrite", s => s.delete("data"))
    await idb("readwrite", s => s.delete("key"))
  } catch { /* уже пусто */ }
}

export function skipTrustedOnce(): void {
  sessionStorage.setItem("muninn.skipTrusted", "1")
}
