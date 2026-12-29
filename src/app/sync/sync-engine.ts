import { reportStorageFailure } from "./sync-state"
import type { RemoteState } from "../../core/vault-v2"
import type { Vault } from "../../core/models"
import { withForcedHistory } from "../../core/history"

// Пока очередь восстанавливается (disk: false) или идёт ротация
// ключа (disk: true), правки запоминаются и повторяются поверх
// нового состояния, а не затираются им.
// 1.0.15: родители слияния и проигравшая версия конфликта
// форсятся в историю базы публикации независимо от settle:
// иначе версии младше 10 минут пропадают без отката.
// Неопубликованного локального родителя в облаке нет — в
// историю ляжет только запись, чей объект существует.
export function forceParents(
  remote: RemoteState,
  entries: { noteId: string; entry?: {
    objectId: string; hash: string; at?: number
    persistedAt?: number; refs?: string[]
  } }[]
): RemoteState {
  let history = remote.state.history
  for (const { noteId, entry } of entries) {
    if (!entry) continue
    history = withForcedHistory(history, noteId, [{
      objectId: entry.objectId, hash: entry.hash,
      at: entry.at ?? Date.now(),
      persistedAt: entry.persistedAt,
      refs: entry.refs ?? []
    }], Date.now())
  }
  return history === remote.state.history
    ? remote
    : { ...remote, state: { ...remote.state, history } }
}

export function createHold(disk: boolean) {
  let done = () => {}
  const ready = new Promise<void>(resolve => { done = resolve })
  return { disk, ready, done, transforms: [] as ((v: Vault) => Vault)[] }
}

// Жизненный цикл изменения не зависит от React. Успешное завершение
// сетевой попытки не равно подтверждению записи в облаке.
export function commitToStorage(options: {
  local: Promise<unknown>
  enqueue: (job: () => Promise<void>) => Promise<void>
  upload: () => Promise<boolean>
  markUnsaved: () => void
  warnIfUnsaved: (message: string) => void
}) {
  let failed = ""
  const stored = options.local.then(() => {}, error => {
    options.markUnsaved()
    failed = reportStorageFailure("save", error)
    throw new Error(failed)
  })
  const settled = stored.catch(() => {})
  let cloudSaved = false
  const synced = options.enqueue(async () => {
    await settled
    try { cloudSaved = await options.upload() }
    finally { if (failed) options.warnIfUnsaved(failed) }
  })
  const durable = stored.then(() => true,
    () => synced.then(() => cloudSaved, () => false))
  return { stored, synced, durable }
}
