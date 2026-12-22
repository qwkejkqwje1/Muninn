import { openDB, type IDBPDatabase } from "idb"

import type { Vault } from "./models"
import type { V2State } from "./crypto"

// Офлайн-очередь (0.3.0, Huginn): зашифрованный снимок ожидающего
// хранилища в IndexedDB. Шифрование — ключом хранилища, тот же
// формат объекта AES-GCM с AAD muninn-v2:pending:<vaultId>, что и
// у облачных объектов. Расшифровать снимок можно только после
// разблокировки, поэтому очередь переживает перезапуск, но не
// блокировку без пароля.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface PendingSnapshot {
  vault: Vault
  base: V2State
  changed: number
  savedAt: number
}

export async function sealPending(
  key: CryptoKey,
  vaultId: string,
  snapshot: PendingSnapshot
): Promise<Uint8Array> {
  // Миниатюры в снимок не кладём: они восстанавливаются из
  // thumbObjectId, а снимок без них в разы меньше и быстрее
  // сериализуется/шифруется на главном потоке.
  const lean: PendingSnapshot = {
    ...snapshot,
    vault: {
      ...snapshot.vault,
      notes: snapshot.vault.notes.map(n => n.images.some(i => i.thumb)
        ? { ...n, images: n.images.map(i => ({ ...i, thumb: undefined })) }
        : n)
    }
  }
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: encoder.encode(
        "muninn-v2:pending:" + vaultId
      )
    },
    key,
    encoder.encode(JSON.stringify(lean))
  ))

  const out = new Uint8Array(12 + cipher.length)
  out.set(iv)
  out.set(cipher, 12)
  return out
}

export async function unsealPending(
  key: CryptoKey,
  vaultId: string,
  bytes: Uint8Array
): Promise<PendingSnapshot> {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12) as BufferSource,
      tagLength: 128,
      additionalData: encoder.encode(
        "muninn-v2:pending:" + vaultId
      )
    },
    key,
    bytes.slice(12) as BufferSource
  )

  return JSON.parse(
    decoder.decode(plain)
  ) as PendingSnapshot
}

// Хранилище снимка вынесено в интерфейс, чтобы логику очереди
// можно было тестировать без IndexedDB.
export interface PendingStore {
  get(id: string): Promise<Uint8Array | undefined>
  put(id: string, bytes: Uint8Array): Promise<void>
  delete(id: string): Promise<void>
}

let database: Promise<IDBPDatabase> | null = null

function db() {
  database ??= openDB("muninn-pending", 1, {
    upgrade(db) {
      db.createObjectStore("snapshots")
    }
  })
  return database
}

export const indexedDbPendingStore: PendingStore = {
  async get(id) {
    const value = await (await db()).get("snapshots", id)
    return value instanceof Uint8Array ? value : undefined
  },
  async put(id, bytes) {
    await (await db()).put("snapshots", bytes, id)
  },
  async delete(id) {
    await (await db()).delete("snapshots", id)
  }
}

export async function savePending(
  key: CryptoKey,
  snapshot: PendingSnapshot,
  store: PendingStore = indexedDbPendingStore
): Promise<void> {
  await store.put(
    snapshot.vault.id,
    await sealPending(key, snapshot.vault.id, snapshot)
  )
}

export async function loadPending(
  key: CryptoKey,
  vaultId: string,
  store: PendingStore = indexedDbPendingStore
): Promise<PendingSnapshot | null> {
  const bytes = await store.get(vaultId)
  if (!bytes) return null

  try {
    return await unsealPending(key, vaultId, bytes)
  } catch {
    // Снимок не расшифровался этим ключом (другое хранилище или
    // повреждение): не трогаем его и не падаем при разблокировке.
    return null
  }
}

export async function clearPending(
  vaultId: string,
  store: PendingStore = indexedDbPendingStore
): Promise<void> {
  await store.delete(vaultId)
}
