// Защита от отката версии (rollback-атака сервера):
// хранит максимальный виденный на этом устройстве generation
// для каждого vaultId. Если сервер внезапно вернёт старый
// манифест с меньшим generation, клиент откажется молча его принять.
//
// 1.0.15: отметка пишется только после успешной загрузки состояния
// (раньше — до скачивания заметок, и прыжок generation в битом или
// чужом манифесте отравлял guard всех устройств) и вместе с
// manifestId, чтобы было видно, какой именно манифест устройство
// принимало. Старый формат отметки (голое число) читается как есть.

import { openDB, type IDBPDatabase } from "idb"

const PREFIX = "muninn.maxGen."

export interface RollbackWatermark {
  generation: number
  manifestId: string | null
}

const EMPTY: RollbackWatermark = { generation: 0, manifestId: null }

// Дубль отметки в IndexedDB переживает чистку localStorage. Любой
// сбой базы не должен мешать открытию хранилища.
let database: Promise<IDBPDatabase> | null = null
const guardDb = async () => database ??= openDB("muninn-guard", 1, {
  upgrade(db) { db.createObjectStore("generations") }
})

// Отметка из любого хранилища: число (формат до 1.0.15) или
// {generation, manifestId}. Мусор — пустая отметка, не ошибка.
function parseWatermark(raw: unknown): RollbackWatermark {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw > 0
      ? { generation: raw, manifestId: null }
      : EMPTY
  }
  if (typeof raw === "string" && raw) {
    try {
      return parseWatermark(JSON.parse(raw))
    } catch {
      return parseWatermark(Number(raw))
    }
  }
  if (raw && typeof raw === "object") {
    const { generation, manifestId } = raw as {
      generation?: unknown; manifestId?: unknown
    }
    if (Number.isSafeInteger(generation) && (generation as number) > 0) {
      return {
        generation: generation as number,
        manifestId: typeof manifestId === "string" && manifestId
          ? manifestId
          : null
      }
    }
  }
  return EMPTY
}

async function mirror(
  vaultId: string, mark: RollbackWatermark
): Promise<void> {
  try {
    const tx = (await guardDb()).transaction("generations", "readwrite")
    const prev = parseWatermark(await tx.store.get(vaultId))
    if (mark.generation > prev.generation ||
        (mark.generation === prev.generation && mark.manifestId &&
          mark.manifestId !== prev.manifestId)) {
      await tx.store.put(
        { generation: mark.generation, manifestId: mark.manifestId },
        vaultId)
    }
    await tx.done
  } catch { /* остаётся localStorage */ }
}

// Вызывается до checkNoRollback: поднимает отметку из IndexedDB.
export async function hydrateRollbackWatermark(vaultId: string): Promise<void> {
  try {
    const stored = parseWatermark(
      await (await guardDb()).get("generations", vaultId))
    const local = getRollbackWatermark(vaultId)
    if (stored.generation > local.generation ||
        (stored.generation === local.generation && stored.manifestId &&
          !local.manifestId)) {
      recordWatermark(vaultId, stored.generation, stored.manifestId)
    }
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

const memoryFallback = new Map<string, RollbackWatermark>()

export function getRollbackWatermark(vaultId: string): RollbackWatermark {
  const st = safeStorage()
  if (!st) return memoryFallback.get(vaultId) ?? EMPTY
  const mark = parseWatermark(st.getItem(PREFIX + vaultId))
  // localStorage могли почистить/перезаписать мусором, а отметка в
  // памяти этой сессии уже была: берём большую, guard не слабеет.
  const memory = memoryFallback.get(vaultId)
  return memory && memory.generation > mark.generation ? memory : mark
}

export function getLastSeenGeneration(vaultId: string): number {
  return getRollbackWatermark(vaultId).generation
}

// Пишет отметку, только если она не слабее прежней: generation не
// понижается никогда, manifestId обновляется при том же generation
// (успешная загрузка того же поколения с известным манифестом).
// Без manifestId при росте generation прежний manifestId не
// сохраняется: он относится к другому манифесту.
export function recordWatermark(
  vaultId: string, generation: number, manifestId?: string | null
): void {
  if (!Number.isSafeInteger(generation) || generation < 1) return
  const prev = getRollbackWatermark(vaultId)
  if (generation < prev.generation) return
  const mark: RollbackWatermark = {
    generation,
    manifestId: manifestId ??
      (generation === prev.generation ? prev.manifestId : null)
  }
  if (mark.generation === prev.generation &&
      mark.manifestId === prev.manifestId) return
  void mirror(vaultId, mark)
  const st = safeStorage()
  if (!st) {
    memoryFallback.set(vaultId, mark)
    return
  }
  try {
    st.setItem(PREFIX + vaultId, JSON.stringify(mark))
    memoryFallback.set(vaultId, mark)
  } catch {
    memoryFallback.set(vaultId, mark)
  }
}

export function recordGeneration(vaultId: string, generation: number): void {
  recordWatermark(vaultId, generation)
}

// Только проверка, без записи: отметку ставит вызывающий после
// успешной загрузки/публикации (recordWatermark с manifestId).
export function checkNoRollback(
  vaultId: string, remoteGeneration: number
): void {
  const seen = getLastSeenGeneration(vaultId)
  if (seen > 0 && remoteGeneration < seen) {
    throw new RollbackError(seen, remoteGeneration)
  }
}

export function assertNoRollback(vaultId: string, remoteGeneration: number): void {
  checkNoRollback(vaultId, remoteGeneration)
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
