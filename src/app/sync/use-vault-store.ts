import { useState, useRef, useEffect } from "react"
import { confirmDialog } from "../../components/ConfirmDialog"
import { checkWraps, trustWraps, wrapsDiffer } from "../../core/wraps"
import type { SyncInfo } from "../../components/CloudIndicator"
import { getHead2, registerDevice, publishHead, CloudError, listDevices } from "../../core/cloud-client"
import { headerMatchesKey, type Session } from "../../core/crypto"
import { deviceIdentity, shouldRegisterDevice, markDeviceRegistered } from "../../core/devices"
import { logDiag } from "../../core/diag-log"
import { saveFastSnapshot } from "../../core/fast-cache"
import { setThumbKey } from "../../core/lazy-thumb"
import { withForcedHistory } from "../../core/history"
import {
  type MergeResult, type ConflictChoices, conflictLosers,
  noteDiffFields, resolveConflicts
} from "../../core/merge"
import { mergeMeta } from "../../core/merge-meta"
import type { Vault, Note } from "../../core/models"
import {
  savePendingDelta, clearPending, quarantinePending
} from "../../core/queue"
import { backgroundPaused } from "../../core/quota"
import { reconcile } from "../../core/reconcile"
import { markTasks } from "../../core/tasks"
import {
  type RemoteState, loadRemoteState, persistV2, loadHeaderWithDigest, updateHeaderV2
} from "../../core/vault-v2"
import { createWriteQueue } from "../../core/write-queue"
import { useWidgetPublisher } from "./use-widget-publisher"

// Пока очередь восстанавливается (disk: false) или идёт ротация
// ключа (disk: true), правки запоминаются и повторяются поверх
// нового состояния, а не затираются им.
// 1.0.15: родители слияния и проигравшая версия конфликта
// форсятся в историю базы публикации независимо от settle:
// иначе версии младше 10 минут пропадают без отката.
// Неопубликованного локального родителя в облаке нет — в
// историю ляжет только запись, чей объект существует.
function forceParents(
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

function createHold(disk: boolean) {
  let done = () => {}
  const ready = new Promise<void>(resolve => { done = resolve })
  return { disk, ready, done, transforms: [] as ((v: Vault) => Vault)[] }
}

const SAVE_FAILED =
  "Не удалось сохранить на устройстве. Проверьте свободное место."

// Huginn Sync: состояние хранилища и всё, что его меняет или отправляет.
// Эффекты расписания — отдельно, в use-sync-lifecycle.ts: их порядок
// относительно остального приложения важен.
export function useVaultStore(initial: Session, trusted: boolean) {
  const [session, setSession] = useState(initial)
  const sessionRef = useRef(initial)
  setThumbKey(sessionRef.current.key)

  const writing = useRef(false)
  const localMutationSeqRef = useRef(0)
  const [initialHold] = useState(() => createHold(false))
  const holdRef = useRef<ReturnType<typeof createHold> | null>(initialHold)
  // Правка есть только в памяти: на диск не легла и не отправлена.
  const unsavedRef = useRef(false)
  // 1.0.19 (F): офлайн-очередь не прочиталась при запуске и её
  // не удалось увести в карантин. Пока флаг стоит, queueSnapshot
  // не перезаписывает старую очередь новой: неотправленные
  // правки не теряются молча. Но флаг не вечный: каждая запись
  // сначала повторяет карантин (сбой мог быть временным), и при
  // успехе новые правки снова пишутся на диск без перезапуска.
  const queueRestoreFailedRef = useRef(false)
  function markQueueRestoreFailed() {
    queueRestoreFailedRef.current = true
  }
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
  const rejectedDigestRef = useRef("")
  const [wrapsSuspect] = useState(() => checkWraps(initial.envelope))
  const pendingRef = useRef(false)
  const awaitingOfferRef = useRef(false)
  const conflictRef = useRef<typeof conflict>(null)
  conflictRef.current = conflict

  useEffect(() => {
    if (wrapsSuspect) {
      setError("Пароль или recovery отличаются от тех, что знает это " +
        "устройство. Если меняли не вы, отзовите устройства и смените пароль.")
    }
  }, [wrapsSuspect])

  function setLocalSession(next: Session) {
    sessionRef.current = next
    setSession(next)
  }

  const outboxRef = useRef<Promise<void>>(Promise.resolve())
  const { publishWidgetFeed } = useWidgetPublisher(sessionRef)

  // Все записи очереди идут строго по одной.
  function serial<T>(job: () => Promise<T>): Promise<T> {
    const result = outboxRef.current.then(job)
    outboxRef.current = result.then(() => {}, () => {})
    return result
  }

  // Повторить карантин непрочитанной очереди. Успех снимает
  // блокировку записи: старые байты сохранены в карантине,
  // новая очередь пишется рядом. Неудача честно пробрасывается:
  // перезаписывать непрочитанную очередь нельзя.
  async function ensureQueueWritable(vaultId: string): Promise<void> {
    if (!queueRestoreFailedRef.current) return
    await quarantinePending(vaultId)
    queueRestoreFailedRef.current = false
  }

  const clearQueue = (vaultId: string) => {
    // 1.0.21: непрочитанную старую очередь не стирает и первая
    // успешная отправка: она уводится в карантин, а не удаляется.
    return serial(async () => {
      await ensureQueueWritable(vaultId)
      await clearPending(vaultId)
    })
  }

  function beginHold() {
    const hold = createHold(true)
    holdRef.current = hold
    return hold
  }

  // Повторить удержанные правки поверх vault и снять удержание.
  function endHold(
    hold: ReturnType<typeof createHold>, vault: Vault
  ): { vault: Vault; replayed: number } {
    const result = hold.transforms.reduce(applyTransform, vault)
    const replayed = hold.transforms.length
    hold.transforms = []
    if (holdRef.current === hold) holdRef.current = null
    hold.done()
    return { vault: result, replayed }
  }

  function finishRestore(snapshot?: { vault: Vault; base: Session["v2"] & object }) {
    if (holdRef.current !== initialHold) return
    if (snapshot) {
      pendingRef.current = true
      const hold = initialHold
      setLocalSession({
        ...sessionRef.current,
        vault: hold.transforms.reduce(applyTransform, snapshot.vault),
        v2: snapshot.base,
        envelope: {
          ...sessionRef.current.envelope,
          revision: snapshot.base.generation
        }
      })
    }
    initialHold.transforms = []
    holdRef.current = null
    initialHold.done()
  }

  function applyTransform(before: Vault, transform: (v: Vault) => Vault): Vault {
    const transformed = transform(before)
    const previousBodies = new Map(before.notes.map(n => [n.id, n.body]))
    const next: Vault = {
      ...transformed,
      notes: transformed.notes.map(note =>
        previousBodies.get(note.id) === note.body
          ? note
          : { ...note, body: markTasks(note.body) }
      )
    }
    const kept = new Set(next.notes.map(n => n.id))
    for (const id of kept) removedIdsRef.current.delete(id)
    for (const note of before.notes) {
      if (!kept.has(note.id)) removedIdsRef.current.add(note.id)
    }
    return next
  }

  // Подтянуть чужие правки. Только когда нечего терять: нет
  // неотправленного, конфликта и открытого редактора.
  async function pullRemote() {
    // Открытый редактор pull не блокирует: чужая правка вливается
    // в черновик живым обновлением (live+absorb в Editor).
    const busyNow = () => writing.current || pendingRef.current ||
      Boolean(conflictRef.current) || Boolean(holdRef.current)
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
          // Ключ тот же, но обёртки пароля/recovery мог подменить
          // любой с full-токеном. Без подтверждения не принимаем.
          // 1.0.18 (B): отказ от заголовка не останавливает pull
          // заметок: пропускаем только приём заголовка.
          let acceptHeader = true
          if (wrapsDiffer(loaded.header, cur0.envelope)) {
            if (rejectedDigestRef.current === loaded.digest) {
              acceptHeader = false
            } else {
              logDiag("error", "Обёртки пароля/recovery изменены извне")
              rejectedDigestRef.current = loaded.digest
              const mine = await confirmDialog({
                title: "Пароль изменён",
                message: "Пароль или ключ восстановления изменены не на этом " +
                  "устройстве. Это сделали вы?",
                confirmLabel: "Да, это я",
                cancelLabel: "Нет или не уверен",
                danger: true
              })
              if (!mine) {
                acceptHeader = false
                const restore = await confirmDialog({
                  title: "Вернуть прежний пароль?",
                  message: "Записать в облако прежние пароль и ключ " +
                    "восстановления с этого устройства? После этого " +
                    "отзовите устройства и смените пароль.",
                  confirmLabel: "Вернуть прежние",
                  danger: true
                })
                if (restore) {
                  const back = await updateHeaderV2(
                    { ...cur0, headerDigest: loaded.digest }, cur0.envelope)
                  setLocalSession({
                    ...sessionRef.current,
                    envelope: {
                      ...back.envelope,
                      revision: sessionRef.current.envelope.revision
                    },
                    headerDigest: back.headerDigest
                  })
                  rejectedDigestRef.current = ""
                } else {
                  setError("Чужой заголовок не принят. Отзовите устройства " +
                    "и проверьте, кто менял пароль.")
                }
              } else {
                trustWraps(loaded.header)
                rejectedDigestRef.current = ""
              }
            }
          }
          if (acceptHeader) {
            // 1.0.19: сессию собираем из текущей, а не из копии до
            // диалога: правки, сделанные пока диалог был открыт,
            // не должны откатываться вместе с версией.
            const latest = sessionRef.current
            const next: Session = {
              ...latest,
              envelope: {
                ...loaded.header, revision: latest.envelope.revision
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
    const remote = await loadRemoteState(cur.key, cur.envelope.vaultId)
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
    // 1.0.15: исчезнувшие при pull помечаются удалёнными
    // навсегда: открытый редактор и stale put/patch не
    // воскресят их тем же id, а честно скажут об удалении.
    const remoteIds = new Set(remote.vault.notes.map(n => n.id))
    for (const note of cur.vault.notes) {
      if (!remoteIds.has(note.id)) removedIdsRef.current.add(note.id)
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
  function queueSnapshot(localVault: Vault) {
    pendingRef.current = true
    return serial(async () => {
      const current = sessionRef.current
      if (!current.v2) return
      await ensureQueueWritable(current.vault.id)
      const delta = await savePendingDelta(current.key, {
        vault: localVault,
        base: current.v2,
        changed: 0,
        savedAt: Date.now()
      })
      unsavedRef.current = false
      return delta.changedCount
    })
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
    for (const note of mergedSession.vault.notes) {
      removedIdsRef.current.delete(note.id)
    }
    pendingRef.current = hasNewerLocal
    unsavedRef.current = hasNewerLocal && unsavedRef.current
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
      await queueSnapshot(sessionRef.current.vault).catch(() => {})
    } else {
      await clearQueue(mergedSession.vault.id).catch(() => {})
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
  ): Promise<boolean> {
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
        return true
      } catch (error) {
        const status = error instanceof CloudError
          ? error.status
          : 0

        if (status === 409) {
          let remote = await loadRemoteState(base.key, base.envelope.vaultId)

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
            // Родители автослияния — в историю независимо от settle.
            remote = forceParents(remote, (result.combined ?? [])
              .flatMap(id => [
                { noteId: id, entry: base.v2?.noteObjects[id] },
                { noteId: id, entry: remote.state.noteObjects[id] }
              ]))
            // Независимые правки: молчаливое слияние поверх
            // удалённой generation.
            vaultToSave = {
              ...vaultToSave,
              notes: result.merged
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
          return false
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
        return false
      }
    }

    // Слишком много повторных конфликтов подряд: локальное
    // состояние сохранено в очередь, владелец решит вручную.
    setLocalSession({ ...base, vault: sessionRef.current.vault })
    const changed = await queueSnapshot(sessionRef.current.vault).catch(() => undefined)
    setSyncInfo({ kind: "pending", changed })
    return false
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
    const nextVault = applyTransform(before.vault, transform)
    const hold = holdRef.current
    hold?.transforms.push(transform)

    const mySeq = ++localMutationSeqRef.current
    awaitingOfferRef.current = false
    setPendingOffer(0)
    pendingRef.current = true
    setLocalSession({ ...before, vault: nextVault })

    const write = hold && !hold.disk
      ? hold.ready.then(() => queueSnapshot(sessionRef.current.vault))
      : queueSnapshot(nextVault)
    let failed = false
    const stored = write.then(() => {}, () => {
      failed = true
      unsavedRef.current = true
      throw new Error(SAVE_FAILED)
    })
    const settled = stored.catch(() => {})

    let cloudSaved = false
    const synced = withWriting(async () => {
      await settled
      if (localMutationSeqRef.current === mySeq) {
        cloudSaved = await attemptSync(
          sessionRef.current.vault,
          conflictRef.current?.choices,
          mySeq
        )
      }
      // Ошибка записи видна и тогда, когда вызывающий ждёт только synced.
      if (failed && unsavedRef.current) setError(SAVE_FAILED)
    })

    // 1.0.18 (A): durable=true только когда правка на диске или
    // в облаке. Inbox по нему решает, можно ли ack-нуть серверу.
    const durable = stored.then(
      () => true,
      () => synced.then(() => cloudSaved, () => false)
    )

    return { stored, synced, durable }
  }

  async function change(
    transform: (v: Vault) => Vault
  ) {
    await commit(transform).synced
  }

  // Как change, но честно падает, если правка не легла ни на
  // устройство, ни в облако. synced ошибку записи глотает (баннер,
  // но resolve), поэтому импорт по change писал «Импорт завершён»
  // даже когда ничего не сохранилось. durable=true — очередь на
  // устройстве или успешная отправка в облако.
  async function changeDurable(
    transform: (v: Vault) => Vault
  ) {
    if (!(await commit(transform).durable)) {
      throw new Error(
        "Не удалось сохранить ни на устройстве, ни в облаке. " +
        "Проверьте свободное место и соединение.")
    }
  }

  // Решение принимается по снимку, а применяется к тому, что есть
  // сейчас: заново читаем облако и сливаем с текущим хранилищем.
  async function applyConflicts() {
    const current = conflictRef.current
    if (!current) return

    await withWriting(async () => {
      let remote = await loadRemoteState(sessionRef.current.key, sessionRef.current.envelope.vaultId)
      let local: Vault
      let result: MergeResult
      do {
        local = sessionRef.current.vault
        result = await reconcile(
          sessionRef.current.key, sessionRef.current.v2, local.notes, remote)
      } while (local !== sessionRef.current.vault)

      const seen = new Set(current.result.conflicts.map(c => c.signature))
      const choices = conflictRef.current?.choices ?? current.choices
      if (result.conflicts.some(c => !seen.has(c.signature))) {
        setConflict({ result, remote, choices })
        setShowConflicts(true)
        setError("Пока конфликт ждал решения, заметки изменились. " +
          "Проверьте обновлённый список и примените ещё раз.")
        return
      }

      // Проигравшая версия конфликта — в историю до публикации.
      remote = forceParents(remote, conflictLosers(result, choices)
        .map(({ noteId, loser }) => ({
          noteId,
          entry: loser === "remote"
            ? remote.state.noteObjects[noteId]
            : sessionRef.current.v2?.noteObjects[noteId]
        })))
      const notes = resolveConflicts(
        result, choices, new Date().toLocaleDateString("ru-RU"))
      const resolved: Vault = {
        ...local,
        ...mergeMeta(sessionRef.current.v2?.meta, local, remote.vault),
        notes
      }
      for (const note of notes) removedIdsRef.current.delete(note.id)

      // База для публикации — удалённое состояние, поверх которого
      // владелец принял решение.
      setLocalSession({
        ...sessionRef.current,
        vault: resolved,
        v2: remote.state,
        envelope: {
          ...sessionRef.current.envelope,
          revision: remote.generation
        }
      })
      await attemptSync(resolved, choices)
    }).catch(error => {
      setError(error instanceof Error
        ? error.message
        : "Не удалось применить решение.")
    })
  }

  async function retryPending() {
    if (writing.current || conflictRef.current || holdRef.current) return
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
    // 1.0.15: удалённую навсегда (в т.ч. pull-ом с другого
    // устройства) заметку stale-снимок не воскрешает вставкой.
    if (removedIdsRef.current.has(n.id) &&
        !sessionRef.current.vault.notes.some(x => x.id === n.id)) {
      // Отклоняем, а не резолвимся: вызывающий не должен показать
      // успех («Сохранено»/тост) рядом с этой ошибкой.
      const message = "Заметка удалена навсегда: эта правка не сохранена."
      setError(message)
      throw new Error(message)
    }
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
    unsavedRef,
    markQueueRestoreFailed,
    restored: initialHold.ready,
    finishRestore,
    beginHold,
    endHold,
    queueSnapshot,
    clearQueue,
    awaitingOfferRef,
    setLocalSession,
    publishWidgetFeed,
    pullRemote,
    registerThisDevice,
    withWriting,
    change,
    changeDurable,
    commit,
    removedIdsRef,
    applyConflicts,
    retryPending,
    run,
    put,
    deviceRef
  }
}
