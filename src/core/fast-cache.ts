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

// 1.0.15: записи сериализованы цепочкой промисов, а поверх свежего
// снимка устаревший не ложится. Раньше параллельные saveFastSnapshot
// (syncSucceeded, pullRemote, смена заголовка) гонялись: медленное
// шифрование старого снимка могло завершиться позже нового и
// откатить мгновенный старт на старую generation. Порядок внутри
// вкладки задаёт цепочка (порядок вызовов), между вкладками —
// монотонный guard по (generation, savedAt) в одной IDB-транзакции
// чтения-записи. savedAt нужен внутри одной generation: смена
// пароля/заголовка generation не двигает, а снимок обновить надо.
interface SnapshotStamp {
  vaultId: string
  generation: number
  savedAt: number
}

const stampOf = (snapshot: FastSnapshot): SnapshotStamp => ({
  vaultId: snapshot.header.vaultId,
  generation: snapshot.v2.generation,
  savedAt: snapshot.savedAt
})

// Устаревший ли входящий снимок относительно уже лежащего.
// Другое хранилище — не устаревший: снимок чужого vault бесполезен,
// его заменяем (переключение аккаунта; clear при выходе и так идёт
// через ту же цепочку).
export function isStaleSnapshot(
  incoming: SnapshotStamp, existing: SnapshotStamp | null
): boolean {
  if (!existing || existing.vaultId !== incoming.vaultId) return false
  if (incoming.generation !== existing.generation) {
    return incoming.generation < existing.generation
  }
  return incoming.savedAt < existing.savedAt
}

let writeChain: Promise<void> = Promise.resolve()

function serial(job: () => Promise<void>): Promise<void> {
  const result = writeChain.then(job, job)
  // Цепочка не должна умирать от одной упавшей записи.
  writeChain = result.then(() => {}, () => {})
  return result
}

export function saveFastSnapshot(
  key: CryptoKey,
  snapshot: FastSnapshot
): Promise<void> {
  if (!hasIDB()) return Promise.resolve()
  return serial(() => saveFastSnapshotNow(key, snapshot))
}

async function saveFastSnapshotNow(
  key: CryptoKey,
  snapshot: FastSnapshot
): Promise<void> {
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
    const stamp = stampOf(snapshot)
    const db = await getDb()
    // Чтение существующего штампа и запись — одна readwrite-
    // транзакция: другая вкладка между ними не вклинится.
    // Штамп лежит рядом с шифротекстом открытым: generation и так
    // видна в голове на сервере, содержимого в нём нет. Старые
    // записи без штампа guard не проверяет (одноразовая миграция:
    // входящий снимок — из живой сессии, а внутри вкладки порядок
    // уже задала цепочка).
    const tx = db.transaction(STORE, "readwrite")
    const existing = await tx.store.get(KEY)
    const existingStamp: SnapshotStamp | null =
      existing && typeof existing.vaultId === "string" &&
      Number.isFinite(existing.generation) &&
      Number.isFinite(existing.savedAt)
        ? {
            vaultId: existing.vaultId,
            generation: existing.generation,
            savedAt: existing.savedAt
          }
        : null
    if (!isStaleSnapshot(stamp, existingStamp)) {
      await tx.store.put({ ...stamp, cipher }, KEY)
    }
    await tx.done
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

export function clearFastSnapshot(): Promise<void> {
  if (!hasIDB()) return Promise.resolve()
  // Через ту же цепочку: уже поставленная в очередь запись не
  // должна воскресить снимок после выхода из аккаунта.
  return serial(async () => {
    try {
      const db = await getDb()
      await db.delete(STORE, KEY)
    } catch {
      // ignore
    }
  })
}
