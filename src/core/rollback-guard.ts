// Защита от отката версии (rollback-атака сервера):
// хранит максимальный виденный на этом устройстве generation
// для каждого vaultId. Если сервер внезапно вернёт старый
// манифест с меньшим generation, клиент откажется молча его принять.

import { openDB, type IDBPDatabase } from "idb"

const PREFIX = "muninn.maxGen."

// Дубль отметки в IndexedDB переживает чистку localStorage. Любой
// сбой базы не должен мешать открытию хранилища.
let database: Promise<IDBPDatabase> | null = null
const guardDb = async () => database ??= openDB("muninn-guard", 1, {
  upgrade(db) { db.createObjectStore("generations") }
})

async function mirror(vaultId: string, generation: number): Promise<void> {
  try {
    const tx = (await guardDb()).transaction("generations", "readwrite")
    const prev = Number(await tx.store.get(vaultId) ?? 0)
    if (generation > prev) await tx.store.put(generation, vaultId)
    await tx.done
  } catch { /* остаётся localStorage */ }
}

// Вызывается до assertNoRollback: поднимает отметку из IndexedDB.
export async function hydrateRollbackWatermark(vaultId: string): Promise<void> {
  try {
    const stored = Number(
      await (await guardDb()).get("generations", vaultId) ?? 0)
    if (stored > getLastSeenGeneration(vaultId)) recordGeneration(vaultId, stored)
  } catch { /* IndexedDB недоступна */ }
}

export class RollbackError extends Error {
  constructor(
    public readonly seen: number,
    public readonly remote: number
  ) {
    super(
      `Обнаружен откат версии хранилища на сервере (получена ${remote}, ` +
      `ранее на этом устройстве была ${seen}). Проверьте целостность облака.`
    )
    this.name = "RollbackError"
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null
  } catch {
    return null
  }
}

const memoryFallback = new Map<string, number>()

export function getLastSeenGeneration(vaultId: string): number {
  const st = safeStorage()
  if (!st) return memoryFallback.get(vaultId) ?? 0
  const raw = st.getItem(PREFIX + vaultId)
  const parsed = raw ? Number(raw) : 0
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0
}

export function recordGeneration(vaultId: string, generation: number): void {
  if (!Number.isSafeInteger(generation) || generation < 1) return
  const prev = getLastSeenGeneration(vaultId)
  if (generation <= prev) return
  void mirror(vaultId, generation)
  const st = safeStorage()
  if (!st) {
    memoryFallback.set(vaultId, generation)
    return
  }
  try {
    st.setItem(PREFIX + vaultId, String(generation))
  } catch {
    memoryFallback.set(vaultId, generation)
  }
}

export function assertNoRollback(vaultId: string, remoteGeneration: number): void {
  const seen = getLastSeenGeneration(vaultId)
  if (seen > 0 && remoteGeneration < seen) {
    throw new RollbackError(seen, remoteGeneration)
  }
  recordGeneration(vaultId, remoteGeneration)
}

export function clearRollbackWatermark(vaultId: string): void {
  memoryFallback.delete(vaultId)
  void guardDb().then(db => db.delete("generations", vaultId)).catch(() => {})
  const st = safeStorage()
  if (!st) return
  try {
    st.removeItem(PREFIX + vaultId)
  } catch {
    // ignore
  }
}
