import { useState, useRef } from "react"
import type { SyncInfo } from "../../components/CloudIndicator"
import { getHead2, registerDevice, publishHead, CloudError, listDevices } from "../../core/cloud-client"
import { headerMatchesKey, type Session } from "../../core/crypto"
import { deviceIdentity, shouldRegisterDevice, markDeviceRegistered } from "../../core/devices"
import { logDiag } from "../../core/diag-log"
import { saveFastSnapshot } from "../../core/fast-cache"
import { setThumbKey } from "../../core/lazy-thumb"
import {
  type MergeResult, type ConflictChoices, noteDiffFields, resolveConflicts
} from "../../core/merge"
import { mergeMeta } from "../../core/merge-meta"
import type { Vault, Note } from "../../core/models"
import { mergeFolderMeta } from "../../core/organization/folder-ops"
import { savePendingDelta, clearPending } from "../../core/queue"
import { backgroundPaused } from "../../core/quota"
import { reconcile } from "../../core/reconcile"
import { markTasks } from "../../core/tasks"
import {
  type RemoteState, loadRemoteState, persistV2, loadHeaderWithDigest
} from "../../core/vault-v2"
import { createWriteQueue } from "../../core/write-queue"
import { useWidgetPublisher } from "./use-widget-publisher"

// Huginn Sync: состояние хранилища и всё, что его меняет или отправляет.
// Эффекты расписания — отдельно, в use-sync-lifecycle.ts: их порядок
// относительно остального приложения важен.
export function useVaultStore(initial: Session, trusted: boolean) {
  const [session, setSession] = useState(initial)
  const sessionRef = useRef(initial)
  setThumbKey(sessionRef.current.key)

  const writing = useRef(false)
  const localMutationSeqRef = useRef(0)
  const removedIdsRef = useRef(new Set<string>())

  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)

  // Huginn Sync: честный статус, очередь и конфликты.
  const [syncInfo, setSyncInfo] = useState<SyncInfo>({
    kind: "synced",
    generation: initial.v2?.generation
  })
  const [conflict, setConflict] = useState<{
    result: MergeResult
    remote: RemoteState
    choices: ConflictChoices
  } | null>(null)
  const [showConflicts, setShowConflicts] = useState(false)
  const [remoteDeviceName, setRemoteDeviceName] = useState("")
  const [pendingOffer, setPendingOffer] = useState(0)
  const deviceRef = useRef(deviceIdentity())
  const pendingRef = useRef(false)
  const awaitingOfferRef = useRef(false)
  const conflictRef = useRef<typeof conflict>(null)
  conflictRef.current = conflict

  function setLocalSession(next: Session) {
    sessionRef.current = next
    setSession(next)
  }

  const outboxRef = useRef<Promise<void>>(Promise.resolve())
  const { publishWidgetFeed } = useWidgetPublisher(sessionRef)

  // Подтянуть чужие правки. Только когда нечего терять: нет
  // неотправленного, конфликта и открытого редактора.
  async function pullRemote() {
    // Открытый редактор pull не блокирует: чужая правка вливается
    // в черновик живым обновлением (live+absorb в Editor).
    const busyNow = () => writing.current || pendingRef.current ||
      Boolean(conflictRef.current)
    if (busyNow() || backgroundPaused()) return
    const seq = localMutationSeqRef.current
    let head
    try {
      head = await getHead2()
    } catch (error) {
      // Отозванное устройство: опрос остановлен в cloud-client,
      // здесь только понятное состояние вместо молчаливого 401
      // каждые 10 секунд и 429 на весь IP (1.0.2).
      if (error instanceof CloudError && error.status === 401) {
        setSyncInfo({ kind: "error" })
        setError(error.message)
        return
      }
      throw error
    }
    // 1.0.9: смена пароля на другом устройстве не двигает
    // generation, поэтому заголовок сверяем отдельно по хэшу из
    // головы. Ключ тот же — тихо принимаем новые обёртки и хэш в
    // сессию и снимок; ключ другой (полная ротация) — не подменяем
    // хэш, а просим войти заново.
    if (head.headerSha256 &&
        head.headerSha256 !== sessionRef.current.headerDigest) {
      const loaded = await loadHeaderWithDigest().catch(() => null)
      const cur0 = sessionRef.current
      if (loaded && loaded.digest !== cur0.headerDigest) {
        if (loaded.header.vaultId === cur0.envelope.vaultId &&
            await headerMatchesKey(loaded.header, cur0.key)) {
          // 1.0.10: ключ тот же, но обёртки пароля/recovery могли
          // сменить не только на другом устройстве владельца:
          // full-токена достаточно, чтобы подменить их. Принимаем
          // заголовок, но показываем заметное уведомление, а не
          // только запись в журнале.
          const wrapsChanged =
            loaded.header.salt !== cur0.envelope.salt ||
            loaded.header.kdf !== cur0.envelope.kdf ||
            JSON.stringify(loaded.header.passwordBox) !==
              JSON.stringify(cur0.envelope.passwordBox) ||
            JSON.stringify(loaded.header.recoveryBox) !==
              JSON.stringify(cur0.envelope.recoveryBox)
          if (wrapsChanged) {
            logDiag("error", "Обёртки пароля/recovery изменены на " +
              "другом устройстве")
            setError("Пароль или recovery изменены на другом " +
              "устройстве. Если это были не вы, смените пароль и " +
              "ключ восстановления и отзовите устройства.")
          }
          const next: Session = {
            ...cur0,
            envelope: {
              ...loaded.header, revision: cur0.envelope.revision
            },
            headerDigest: loaded.digest
          }
          setLocalSession(next)
          logDiag("info", "Заголовок обновлён с другого устройства")
          if (trusted && next.v2) {
            void saveFastSnapshot(next.key, {
              header: next.envelope, headerDigest: next.headerDigest,
              vault: next.vault, v2: next.v2, savedAt: Date.now()
            })
          }
        } else {
          setError("Ключ хранилища сменили на другом устройстве. " +
            "Выйдите и войдите заново с новым паролем.")
          return
        }
      }
    }
    const cur = sessionRef.current
    if (busyNow() || !head.exists || !head.generation ||
        head.generation <= (cur.v2?.generation ?? 0)) return
    const remote = await loadRemoteState(cur.key)
    if (busyNow() || seq !== localMutationSeqRef.current) return
    const next: Session = {
      ...cur,
      vault: remote.vault,
      v2: remote.state,
      envelope: { ...cur.envelope, revision: remote.generation }
    }
    // Заметка, вернувшаяся с другого устройства, снова обычная:
    // блокировка сохранения после удаления навсегда снимается.
    for (const note of remote.vault.notes) {
      removedIdsRef.current.delete(note.id)
    }
    setLocalSession(next)
    setSyncInfo({
      kind: "synced", generation: remote.generation, at: Date.now()
    })
    if (trusted) {
      void saveFastSnapshot(next.key, {
        header: next.envelope, headerDigest: next.headerDigest,
        vault: next.vault,
        v2: remote.state, savedAt: Date.now()
      })
    }
    void publishWidgetFeed(next.vault, remote.generation)
  }

  // В офлайн-очередь кладётся дельта относительно базы, а не снимок
  // всего хранилища: buildDelta внутри savePendingDelta заодно
  // считает изменённые заметки для индикатора синхронизации.
  async function queueSnapshot(localVault: Vault) {
    const current = sessionRef.current
    if (!current.v2) return

    const delta = await savePendingDelta(current.key, {
      vault: localVault,
      base: current.v2,
      changed: 0,
      savedAt: Date.now()
    })
    pendingRef.current = true
    return delta.changedCount
  }

  function registerThisDevice() {
    if (!shouldRegisterDevice()) return
    const device = deviceRef.current
    registerDevice(device.id, device.name)
      .then(() => markDeviceRegistered())
      .catch(() => {})
  }

  async function syncSucceeded(next: Session, seqAtStart?: number) {
    // Если пока шла долгая загрузка в облако, пользователь успел
    // переключить ещё задачи или добавить новую — НЕ откатываем
    // локальный vault назад, обновляем только метаданные v2/ревизию.
    const hasNewerLocal =
      seqAtStart !== undefined && localMutationSeqRef.current !== seqAtStart
    const mergedSession: Session = hasNewerLocal
      ? {
          ...next,
          vault: sessionRef.current.vault
        }
      : next
    setLocalSession(mergedSession)
    pendingRef.current = false
    awaitingOfferRef.current = false
    setPendingOffer(0)
    setConflict(null)
    setShowConflicts(false)
    setSyncInfo({
      kind: "synced",
      generation: next.v2?.generation,
      at: Date.now()
    })
    // Если есть более новая неотправленная правка, копию не стираем.
    // Но её снимок записан со старой базой: после перезапуска наша же
    // публикация выглядела бы чужой правкой. Переписываем с новой.
    if (hasNewerLocal) {
      await (outboxRef.current = outboxRef.current
        .then(() => queueSnapshot(sessionRef.current.vault))
        .then(() => {}, () => {}))
    } else {
      await (outboxRef.current = outboxRef.current
        .then(() => clearPending(mergedSession.vault.id))
        .catch(() => {}))
    }
    if (trusted && next.v2) {
      void saveFastSnapshot(mergedSession.key, {
        header: mergedSession.envelope,
        headerDigest: mergedSession.headerDigest,
        vault: mergedSession.vault,
        v2: next.v2,
        savedAt: Date.now()
      })
    }
    registerThisDevice()
    void publishWidgetFeed(next.vault, next.v2?.generation ?? 0)
  }

  // Манифесты, отправленные этой вкладкой. Не localStorage: соседняя
  // вкладка приняла бы чужую публикацию за свою и затёрла правку.
  const sentManifestsRef = useRef(new Set<string>())

  // Одна попытка синхронизации локального состояния. Повторный 409
  // во время слияния обрабатывается новым витком слияния, выборы
  // владельца сохраняются по подписи пары версий.
  async function attemptSync(
    localVault: Vault,
    choices: ConflictChoices = {},
    seqAtStart: number = localMutationSeqRef.current
  ): Promise<void> {
    let vaultToSave = localVault
    let base = sessionRef.current

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const next = await persistV2(
          { ...base, vault: vaultToSave },
          vaultToSave,
          deviceRef.current.id,
          (expected, manifestId, generation) => {
            sentManifestsRef.current.add(manifestId)
            return publishHead(expected, manifestId, generation)
          }
        )
        await syncSucceeded(next, seqAtStart)
        return
      } catch (error) {
        const status = error instanceof CloudError
          ? error.status
          : 0

        if (status === 409) {
          const remote = await loadRemoteState(base.key)

          // Облако держит нашу же публикацию, ответ на которую не
          // дошёл: это новая база, а не чужая правка.
          if (sentManifestsRef.current.has(remote.manifestId)) {
            vaultToSave = sessionRef.current.vault
            base = {
              ...base,
              vault: vaultToSave,
              v2: remote.state,
              envelope: { ...base.envelope, revision: remote.generation }
            }
            setLocalSession(base)
            continue
          }

          // Берём самое свежее локальное состояние: правки могли
          // появиться, пока шла загрузка.
          let result: MergeResult
          do {
            vaultToSave = sessionRef.current.vault
            result = await reconcile(
              base.key, base.v2, vaultToSave.notes, remote)
          } while (vaultToSave !== sessionRef.current.vault)

          // Настройки другого устройства не затираются и при конфликте.
          vaultToSave = {
            ...vaultToSave,
            ...mergeMeta(base.v2?.meta, vaultToSave, remote.vault)
          }

          if (!result.conflicts.length) {
            // Независимые правки: молчаливое слияние поверх
            // удалённой generation.
            vaultToSave = {
              ...vaultToSave,
              notes: result.merged,
              folders: mergeFolderMeta(
                vaultToSave.folders, remote.vault.folders)
            }
            base = {
              ...base,
              vault: vaultToSave,
              v2: remote.state,
              envelope: {
                ...base.envelope,
                revision: remote.generation
              }
            }
            setLocalSession(base)
            continue
          }

          const keptChoices: ConflictChoices = {}
          for (const item of result.conflicts) {
            if (choices[item.signature]) {
              keptChoices[item.signature] = choices[item.signature]
            }
          }

          // Диагностика без содержимого: какими полями версии
          // реально различаются (имена полей и счётчики).
          const fieldCounts = new Map<string, number>()
          for (const item of result.conflicts.slice(0, 200)) {
            for (const field of noteDiffFields(item.local, item.remote)) {
              fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1)
            }
          }
          logDiag("info",
            "Конфликты синхронизации: " + result.conflicts.length +
            "; различающиеся поля: " +
            [...fieldCounts].map(([f, n]) => f + "=" + n).join(", "))

          setLocalSession({ ...base, vault: sessionRef.current.vault })
          setConflict({ result, remote, choices: keptChoices })
          setShowConflicts(true)
          setSyncInfo({ kind: "conflict" })
          await queueSnapshot(sessionRef.current.vault).catch(() => {})

          if (remote.deviceId) {
            listDevices()
              .then(devices => setRemoteDeviceName(
                devices.find(d => d.id === remote.deviceId)?.name ?? ""
              ))
              .catch(() => {})
          }
          return
        }

        if (status === 401) {
          // Честная ошибка доступа. Снимок всё равно кладём в
          // очередь: локальные правки не должны пропасть при
          // перезапуске, пока владелец чинит серверный ключ.
          setLocalSession({ ...base, vault: sessionRef.current.vault })
          await queueSnapshot(sessionRef.current.vault).catch(() => {})
          setSyncInfo({ kind: "error" })
          throw error
        }

        if (error instanceof Error && error.name === "ZodError") {
          setError("Данные не прошли проверку и не отправлены. " +
            "Проверьте последнюю изменённую заметку.")
        }

        // Сеть или серверная ошибка: офлайн-очередь.
        setLocalSession({ ...base, vault: sessionRef.current.vault })
        const changed = await queueSnapshot(sessionRef.current.vault)
          .catch(() => undefined)
        setSyncInfo({
          kind: navigator.onLine ? "pending" : "offline",
          changed
        })
        return
      }
    }

    // Слишком много повторных конфликтов подряд: локальное
    // состояние сохранено в очередь, владелец решит вручную.
    setLocalSession({ ...base, vault: sessionRef.current.vault })
    const changed = await queueSnapshot(sessionRef.current.vault).catch(() => undefined)
    setSyncInfo({ kind: "pending", changed })
  }

  const [enqueue] = useState(() => createWriteQueue(active => {
    writing.current = active
    setBusy(active)
  }))

  function withWriting<T>(action: () => Promise<T>): Promise<T> {
    return enqueue(async () => {
      setError("")
      return action()
    })
  }

  // stored: правка записана на устройстве. synced: отработала отправка.
  function commit(transform: (v: Vault) => Vault) {
    const before = sessionRef.current
    const transformed = transform(before.vault)

    const previousBodies = new Map(
      before.vault.notes.map(n => [n.id, n.body])
    )
    const nextVault: Vault = {
      ...transformed,
      notes: transformed.notes.map(note =>
        previousBodies.get(note.id) === note.body
          ? note
          : { ...note, body: markTasks(note.body) }
      )
    }

    const kept = new Set(nextVault.notes.map(n => n.id))
    for (const id of kept) removedIdsRef.current.delete(id)
    for (const note of before.vault.notes) {
      if (!kept.has(note.id)) removedIdsRef.current.add(note.id)
    }

    const mySeq = ++localMutationSeqRef.current
    awaitingOfferRef.current = false
    setPendingOffer(0)
    setLocalSession({ ...before, vault: nextVault })

    const stored = outboxRef.current
      .then(() => queueSnapshot(nextVault))
      .then(() => {}, () => {
        throw new Error(
          "Не удалось сохранить на устройстве. Проверьте свободное место.")
      })
    const settled = stored.catch(() => {})
    outboxRef.current = settled

    const synced = withWriting(async () => {
      await settled
      if (localMutationSeqRef.current !== mySeq) return
      await attemptSync(
        sessionRef.current.vault,
        conflictRef.current?.choices,
        mySeq
      )
    })

    return { stored, synced }
  }

  async function change(
    transform: (v: Vault) => Vault
  ) {
    await commit(transform).synced
  }

  async function applyConflicts() {
    const current = conflictRef.current
    if (!current) return

    await withWriting(async () => {
      const date = new Date().toLocaleDateString("ru-RU")
      const notes = resolveConflicts(
        current.result,
        current.choices,
        date
      )
      const resolved: Vault = {
        ...sessionRef.current.vault,
        notes
      }
      for (const note of notes) removedIdsRef.current.delete(note.id)

      // База для публикации — удалённое состояние, поверх которого
      // владелец принял решение.
      setLocalSession({
        ...sessionRef.current,
        vault: resolved,
        v2: current.remote.state,
        envelope: {
          ...sessionRef.current.envelope,
          revision: current.remote.generation
        }
      })
      await attemptSync(resolved, current.choices)
    })
  }

  async function retryPending() {
    if (writing.current || conflictRef.current) return
    if (!pendingRef.current) return

    await withWriting(async () => {
      awaitingOfferRef.current = false
      setPendingOffer(0)
      await attemptSync(sessionRef.current.vault)
    }).catch(error => {
      setError(
        error instanceof Error
          ? error.message
          : "Не удалось отправить изменения."
      )
    })
  }

  function run(action: Promise<void>) {
    action.catch(e => {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось сохранить данные."
      )
    })
  }

  async function put(n: Note) {
    await change(v => ({
      ...v,
      notes: v.notes.some(x => x.id === n.id)
        ? v.notes.map(x => x.id === n.id ? n : x)
        : [n, ...v.notes]
    }))
  }

  return {
    session,
    sessionRef,
    vault: session.vault,
    writing,
    busy,
    setBusy,
    error,
    setError,
    syncInfo,
    setSyncInfo,
    conflict,
    setConflict,
    conflictRef,
    showConflicts,
    setShowConflicts,
    remoteDeviceName,
    pendingOffer,
    setPendingOffer,
    pendingRef,
    awaitingOfferRef,
    setLocalSession,
    publishWidgetFeed,
    pullRemote,
    registerThisDevice,
    withWriting,
    change,
    commit,
    removedIdsRef,
    applyConflicts,
    retryPending,
    run,
    put,
    deviceRef
  }
}
