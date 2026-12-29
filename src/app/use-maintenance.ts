import { clearPublicLinks } from "../core/external"
import { trustWraps, wrapsDiffer } from "../core/wraps"
import { useState, useMemo, useEffect, useRef } from "react"
import {
  alertDialog, confirmDialog, copyTextDialog
} from "../components/ConfirmDialog"
import { hydrateVault } from "../core/attachment-cache"
import {
  type CloudStorageStats, getStorageStats, publishRekey, listObjects,
  cleanupObjects, CloudError, disconnectCloud, getHead2,
  checkAdminAccess
} from "../core/cloud-client"
import {
  rekeyEnvelope, rotateVaultKey, encryptVault, headerMatchesKey
} from "../core/crypto"
import { clearFastSnapshot, saveFastSnapshot } from "../core/fast-cache"
import type { Vault } from "../core/models"
import { findOrphans } from "../core/orphans"
import { buildGcReport, type GcReport } from "../core/gc-report"
import { restorePointProtectedIds } from "../core/restore-points"
import {
  autoGcDue, autoGcPlan, loadAutoGcSeen, saveAutoGcSeen,
  updateAutoGcSeen, type AutoGcState
} from "../core/auto-gc"
import { logDiag } from "../core/diag-log"
import { backup, backupChunkedZip, exportObsidian } from "../core/portable"
import { markBackupDownloaded } from "../core/backup-reminder"
import { base64PayloadBytes, formatBytes } from "../core/storage-usage"
import { clearTrust, rememberDevice } from "../core/trust"
import { checkVault } from "../core/vault-check"
import {
  updateHeaderV2, persistV2, reencryptHistory, loadRemoteState,
  headerDigestOfEnvelope, resolveHeaderDigest, loadHeaderWithDigest
} from "../core/vault-v2"
import { rotateVaultKeys } from "../core/rotation-keys"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"

// Обслуживание хранилища: объём, мусор, проверка, копии, смена ключа.
type Deps =
  Pick<ReturnType<typeof useVaultStore>,
    "vault" | "withWriting" | "sessionRef" | "setLocalSession" |
    "deviceRef" | "pendingRef" | "setError" | "setBusy" | "writing" |
    "conflictRef" | "session" | "restored" | "beginHold" | "endHold" |
    "queueSnapshot" | "clearQueue"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "editor"> &
  {
    trusted: boolean
  }

// Ссылки на объекты после ротации берём из перешифрованного
// хранилища: черновик мог принести старые.
function keepRefs(vault: Vault, rotated: Vault): Vault {
  const refs = new Map(rotated.notes.flatMap(n =>
    [...n.images, ...(n.files ?? [])].map(a => [a.id, a] as const)))
  const swap = <T extends { id: string }>(a: T) => (refs.get(a.id) as T | undefined) ?? a
  return {
    ...vault,
    notes: vault.notes.map(n => ({
      ...n,
      images: n.images.map(swap),
      ...(n.files ? { files: n.files.map(swap) } : {})
    }))
  }
}

export function useMaintenance({
  vault, editor, withWriting, sessionRef, setLocalSession, deviceRef,
  pendingRef, trusted, setError, setBusy, writing, conflictRef, session,
  restored, beginHold, endHold, queueSnapshot, clearQueue
}: Deps) {
  const [cloudStats, setCloudStats] = useState<CloudStorageStats | null>(null)

  const [cleanupMessage, setCleanupMessage] = useState("")
  const [dataTask, setDataTask] = useState("")
  // 1.0.10: авто-чистка по умолчанию ВЫКЛЮЧЕНА (аудит 1.0.9:
  // удаление необратимо, включение — осознанный выбор в
  // Настройки → Данные и облако). Настройка устройства; устройства,
  // где тумблер не трогали, после обновления получат выключенную.
  const [autoGcEnabled, setAutoGcEnabledState] = useState(
    () => localStorage.getItem("muninn.autoGc") === "1")
  const autoGcEnabledRef = useRef(autoGcEnabled)
  autoGcEnabledRef.current = autoGcEnabled
  const autoGcRunningRef = useRef(false)
  function setAutoGcEnabled(value: boolean) {
    localStorage.setItem("muninn.autoGc", value ? "1" : "0")
    setAutoGcEnabledState(value)
  }

  const { imagesBytes, size, imagesCount, trashBytes } = useMemo(() => {
    let imgB = 0
    let thumbB = 0
    let imgCount = 0
    let textB = 0
    let delB = 0

    for (const n of vault.notes) {
      // Быстрая оценка UTF-8 размера текста без JSON.stringify всего хранилища
      const noteTextBytes =
        (n.title.length + n.body.length + n.folder.length) * 2 +
        n.tags.reduce((s, t) => s + t.length * 2 + 4, 0) +
        180
      textB += noteTextBytes

      let noteImgBytes = 0
      for (const i of n.images) {
        imgCount++
        const b = i.size ?? (i.data ? base64PayloadBytes(i.data) : 0)
        const tb = i.thumb ? base64PayloadBytes(i.thumb) : 0
        imgB += b
        thumbB += tb
        noteImgBytes += b + tb
      }

      if (n.deleted) {
        delB += noteTextBytes + noteImgBytes
      }
    }

    return {
      imagesBytes: imgB,
      size: textB + imgB + thumbB,
      imagesCount: imgCount,
      trashBytes: delB
    }
  }, [vault.notes])

  // Статистика сканирует все объекты в D1: запрашиваем один раз
  // при открытии, а не после каждого сохранения (revision).
  useEffect(() => {
    getStorageStats().then(setCloudStats).catch(() => {})
  }, [])

  const openEditorRef = useRef(false)
  openEditorRef.current = Boolean(editor)

  function performRekey(
    currentPass: string,
    nextPass: string,
    rotateRecovery: boolean,
    fullKeyRotation = false,
    revokeAccess = false
  ): Promise<string | undefined> {
    return withWriting(() => rekey(
      currentPass, nextPass, rotateRecovery, fullKeyRotation,
      revokeAccess))
  }

  async function rekey(
    currentPass: string,
    nextPass: string,
    rotateRecovery: boolean,
    fullKeyRotation = false,
    revokeAccess = false
  ): Promise<string | undefined> {
    await restored
    // 1.0.19 (E): отзыв всех доступов — только главный ключ.
    // Проверяем права до перешифровки всего хранилища, а не
    // получаем 403 в самом конце.
    if (revokeAccess) {
      if (!(await checkAdminAccess())) {
        throw new Error(
          "Отзыв всех доступов при смене ключа требует главный " +
          "ключ сервера. Войдите с главным ключом, а не как " +
          "доверенное устройство, или уберите галочку отзыва.")
      }
    }
    const current = sessionRef.current
    // 1.0.21: новую recovery-фразу показываем и подтверждаем ДО
    // публикации. Если сеть пропадёт в момент записи, фраза уже
    // у владельца, а не потеряна вместе с ответом сервера.
    const confirmRecoverySaved = async (recovery?: string) => {
      if (!recovery) return
      await copyTextDialog(
        "Новый ключ восстановления — сохраните его", recovery)
      const saved = await confirmDialog({
        title: "Ключ восстановления сохранён?",
        message: "После успешной смены старая фраза перестанет " +
          "работать. Если публикация не удастся, старая фраза " +
          "может всё ещё действовать — не выбрасывайте её, пока " +
          "смена не завершится успешно.",
        confirmLabel: "Сохранил, продолжить",
        cancelLabel: "Отмена",
        danger: true
      })
      if (!saved) throw new Error("Смена отменена: ключ восстановления не сохранён.")
    }
    if (fullKeyRotation && current.v2?.damaged?.length) {
      throw new Error("Есть повреждённые заметки: смена ключа потеряла бы их.")
    }
    if (!fullKeyRotation) {
      const { envelope: nextEnvelope, recovery } = await rekeyEnvelope(
        current.envelope,
        currentPass,
        nextPass,
        rotateRecovery
      )
      await confirmRecoverySaved(recovery)
      let sealed: typeof nextEnvelope
      let headerDigest: string
      try {
        ;({ envelope: sealed, headerDigest } =
          await updateHeaderV2(current, nextEnvelope))
      } catch (error) {
        // 1.0.18 (G): ответ мог потеряться уже после записи на
        // сервере. Если заголовок там уже новый, смена состоялась:
        // возвращаем recovery-фразу, а не теряем её с ошибкой.
        const onServer = await loadHeaderWithDigest().catch(() => null)
        // 1.0.19 (G): хэш сравнивать нельзя — updateHeaderV2
        // перешифровывает dataBox со случайным IV, байты всегда
        // другие. Сравниваем обёртки и ключ.
        if (!onServer ||
            wrapsDiffer(onServer.header, nextEnvelope) ||
            !(await headerMatchesKey(onServer.header, current.key)))
          throw error
        sealed = onServer.header
        headerDigest = onServer.digest
      }
      // Пока шёл запрос, могли появиться правки: берём текущую сессию.
      const latest = sessionRef.current
      trustWraps(sealed)
      setLocalSession({
        ...latest,
        envelope: { ...sealed, revision: latest.envelope.revision },
        headerDigest
      })
      // 1.0.9: снимок доверенного устройства обновляем сразу, а не
      // при следующей правке заметки: иначе перезагрузка поднимала
      // старый пароль и хэш, и вторая смена пароля упиралась в
      // CAS-отказ «изменён на другом устройстве».
      if (trusted && current.v2) {
        void saveFastSnapshot(current.key, {
          header: sealed,
          headerDigest,
          vault: sessionRef.current.vault,
          v2: sessionRef.current.v2 ?? current.v2,
          savedAt: Date.now()
        })
      }
      return recovery
    }

    const hold = beginHold()
    let revokeFailed = false
    try {
      // 1.0.9: CAS заголовка проверяем до дорогой перешифровки:
      // пароль могли сменить на другом устройстве после загрузки.
      const expectedHeaderSha256 = await resolveHeaderDigest(current)

      // Полная ротация 256-битного ключа хранилища: загружаем все оригиналы,
      // генерируем новый vaultKey + Argon2id-обёртку и перешифровываем все объекты.
      const hydrated = await hydrateVault(current, current.vault, {
        includeDeleted: true
      })
      const strippedVault: Vault = {
        ...hydrated,
        notes: hydrated.notes.map(n => ({
          ...n,
          images: n.images.map(img => ({
            ...img,
            objectId: undefined,
            hash: undefined,
            thumbObjectId: undefined,
            thumbHash: undefined
          })),
          files: n.files?.map(f => ({
            ...f,
            objectId: undefined,
            hash: undefined
          }))
        }))
      }
      const { session: rotated, recovery } = await rotateVaultKey(
        current.envelope,
        currentPass,
        nextPass,
        strippedVault
      )
      // Ключи виджета задач и sealed inbox завёрнуты в vaultKey:
      // переоборачиваем под новый, иначе виджет и inbox молча умрут.
      // При отзыве сами ключи меняются (1.0.15): виджет отключается,
      // пара inbox новая, подключённые клиенты настраиваются заново.
      await confirmRecoverySaved(recovery)
      const rewrappedVault = await rotateVaultKeys(
        current.key, rotated.key, strippedVault, revokeAccess)
      let persisted: Awaited<ReturnType<typeof persistV2>>
      try {
        persisted = await persistV2(
        {
          ...rotated,
          vault: rewrappedVault,
          v2: {
            manifestId: current.v2?.manifestId ?? null,
            generation: current.v2?.generation ?? 0,
            noteObjects: {},
            attachments: {},
            history: await reencryptHistory(current, rotated.key)
          }
        },
        rewrappedVault,
        deviceRef.current.id,
        // Заголовок и манифест переключаются одной операцией.
        async (expected, manifestId, generation) => {
          const reply = await publishRekey(expected, manifestId, generation,
            rotated.envelope, revokeAccess, expectedHeaderSha256)
          revokeFailed = Boolean(reply?.revokeFailed)
        }
        )
      } catch (error) {
        // 1.0.19 (G, полная ротация): ответ publishRekey мог
        // потеряться после записи. Если заголовок на сервере уже
        // новый и открывается новым ключом, ротация состоялась:
        // подхватываем состояние с сервера и возвращаем recovery,
        // а не теряем фразу с ошибкой.
        const onServer = await loadHeaderWithDigest().catch(() => null)
        if (!onServer ||
            wrapsDiffer(onServer.header, rotated.envelope) ||
            !(await headerMatchesKey(onServer.header, rotated.key)))
          throw error
        const remote = await loadRemoteState(
          rotated.key, rotated.envelope.vaultId)
        persisted = {
          ...rotated,
          envelope: {
            ...onServer.header, revision: remote.generation
          },
          vault: remote.vault,
          v2: remote.state,
          headerDigest: onServer.digest
        }
        if (revokeAccess) revokeFailed = true
      }
      persisted.headerDigest =
        await headerDigestOfEnvelope(rotated.envelope)
      trustWraps(rotated.envelope)
      // Правки, сделанные во время ротации, повторяем поверх результата.
      const { vault: latestVault, replayed } = endHold(hold, persisted.vault)
      setLocalSession({
        ...persisted,
        vault: replayed ? keepRefs(latestVault, persisted.vault) : latestVault
      })
      // Очередь под старым ключом новым не читается, а все правки
      // только что опубликованы под новым: удаляем её целиком,
      // чтобы зашифрованные заметки не остались на устройстве.
      await clearQueue(persisted.vault.id).catch(() => {})
      pendingRef.current = false
      if (replayed) {
        await queueSnapshot(sessionRef.current.vault).catch(() => {})
      }
      await clearFastSnapshot()
      // Реестр публичных ссылок содержит ключи расшифровки.
      if (revokeAccess && !revokeFailed) clearPublicLinks()
      if (revokeFailed) {
        // Не отключаемся: владельцу нужен доступ, чтобы отозвать повторно.
        void alertDialog("Ключ сменён, но отозвать доступы не удалось: " +
          "старые токены могут работать. Отзовите устройства вручную " +
          "или повторите смену ключа с отзывом.", "Отзыв не выполнен")
      }
      if (revokeAccess && !revokeFailed) {
        // Токен этого устройства тоже отозван: доверие сбрасываем,
        // следующий вход — с ключом сервера и мастер-паролем.
        // disconnectCloud: иначе первый же опрос получит 401 и
        // приложение закроется (1.0.6) до того, как пользователь
        // успеет сохранить новый ключ восстановления.
        await clearTrust().catch(() => {})
        disconnectCloud()
      } else if (trusted) {
        await rememberDevice(persisted)
        if (persisted.v2) {
          void saveFastSnapshot(persisted.key, {
            header: persisted.envelope,
            headerDigest: persisted.headerDigest,
            vault: sessionRef.current.vault,
            v2: persisted.v2,
            savedAt: Date.now()
          })
        }
      }
      return recovery
    } finally {
      // Ошибка ротации: правки уже в сессии и в очереди, снимаем удержание.
      if (hold.transforms.length) hold.transforms = []
      endHold(hold, sessionRef.current.vault)
    }
  }

  // Только чтение: реестр сервера против локального состояния.
  async function reportGarbage(): Promise<GcReport> {
    const current = sessionRef.current
    if (!current.v2?.manifestId) {
      throw new Error("Нет активного облачного манифеста.")
    }
    logDiag("info", "Отчёт о мусоре: начат")
    try {
      const { objects } = await listObjects()
      // Голова читается после реестра: если другое устройство успело
      // сохранить, отчёт по старому состоянию не строится.
      const head = await getHead2()
      if (head.generation !== current.v2.generation) {
        throw new Error("Хранилище изменено на другом устройстве. " +
          "Дождитесь синхронизации и повторите.")
      }
      // 1.0.31: объекты точек восстановления — живые, не кандидаты.
      const { ids: protectedIds } =
        await restorePointProtectedIds(current.key)
      const report = buildGcReport(
        current.v2, current.vault, objects, Date.now(), protectedIds)
      logDiag("info", `Отчёт о мусоре: объектов ${report.total.count}, ` +
        `кандидатов ${report.candidates.length}`)
      return report
    } catch (error) {
      logDiag("error", "Отчёт о мусоре: " + (error as Error).message)
      throw error
    }
  }

  // Удаление пачками по 10 (лимит подзапросов воркера), три пачки
  // параллельно: у каждого вызова свой бюджет. Смена generation
  // останавливает проход, уже удалённое не откатывается.
  async function deleteBatches(
    ids: string[], generation: number,
    onProgress: (done: number, deleted: number) => void,
    shouldStop: () => boolean = () => false
  ) {
    const BATCH = 10
    const batches: string[][] = []
    for (let i = 0; i < ids.length; i += BATCH)
      batches.push(ids.slice(i, i + BATCH))
    let next = 0
    let done = 0
    let deleted = 0
    let skipped = 0
    let failed = 0
    let freedBytes = 0
    let generationChanged = false
    let stopped = false
    const worker = async () => {
      while (next < batches.length) {
        if (generationChanged) return
        if (shouldStop()) { stopped = true; return }
        const batch = batches[next++]
        try {
          const result = await cleanupObjects(batch, generation)
          deleted += result.deleted
          skipped += result.skipped
          failed += result.failed ?? 0
          freedBytes += result.freedBytes
        } catch (e) {
          if (e instanceof CloudError && e.code === "REVISION_CONFLICT") {
            generationChanged = true
            return
          }
          throw e
        }
        done += batch.length
        onProgress(done, deleted)
      }
    }
    await Promise.all([worker(), worker(), worker()])
    return { deleted, skipped, failed, freedBytes, generationChanged,
      stopped, done }
  }

  // 1.0.8: фоновая авто-чистка. Только давно осиротевшие объекты,
  // только при тихой синхронизации и совпадающей голове; живые,
  // история и свежие недоступны по плану отчёта. Ошибки не пугают
  // баннером: запись в журнал и строка в настройках.
  async function tryAutoGc() {
    if (!autoGcEnabledRef.current || autoGcRunningRef.current) return
    const current = sessionRef.current
    if (!current.v2?.manifestId || current.v2.damaged?.length) return
    if (writing.current || pendingRef.current || conflictRef.current)
      return
    let state: AutoGcState = { lastAttemptAt: 0, lastFinishedAt: 0 }
    try {
      state = { ...state,
        ...JSON.parse(localStorage.getItem("muninn.autoGcState") || "{}") }
    } catch { /* битое состояние — считаем, что прохода не было */ }
    const now = Date.now()
    if (!autoGcDue(state, now)) return
    autoGcRunningRef.current = true
    const saveState = (patch: Partial<AutoGcState>) => {
      state = { ...state, ...patch }
      localStorage.setItem("muninn.autoGcState", JSON.stringify(state))
    }
    saveState({ lastAttemptAt: now })
    try {
      const { objects } = await listObjects()
      const head = await getHead2()
      if (head.generation !== current.v2.generation) return
      const { ids: protectedIds } =
        await restorePointProtectedIds(current.key)
      const report = buildGcReport(
        current.v2, current.vault, objects, Date.now(), protectedIds)
      if (report.missing.length) {
        logDiag("error", "Авто-чистка остановлена: нужных объектов нет " +
          "в облаке: " + report.missing.length)
        setCleanupMessage("Авто-чистка не запущена: нужных объектов нет " +
          "в облаке (" + report.missing.length + "). Сделайте экспорт и " +
          "«Проверить копию».")
        saveState({ lastFinishedAt: Date.now() })
        return
      }
      // Отметки первого обнаружения обновляем только по надёжному
      // отчёту (missing пуст, голова совпала): объект удалится не
      // раньше недели после того, как впервые замечен ненужным.
      const seen = updateAutoGcSeen(
        loadAutoGcSeen(),
        report.candidates.map(candidate => candidate.id),
        Date.now())
      saveAutoGcSeen(seen)
      const plan = autoGcPlan(report, Date.now(), seen)
      if (!plan.worthIt) {
        saveState({ lastFinishedAt: Date.now() })
        return
      }
      logDiag("info", "Авто-чистка: кандидатов, замеченных ненужными " +
        "больше недели назад, " +
        plan.total.count + ", " + formatBytes(plan.total.bytes))
      let lastShown = 0
      const result = await deleteBatches(
        plan.ids, current.v2.generation,
        done => {
          if (Date.now() - lastShown < 2000) return
          lastShown = Date.now()
          setCleanupMessage("Авто-чистка мусора: " + done + " / " +
            plan.ids.length + "…")
        },
        () => !autoGcEnabledRef.current)
      logDiag("info", "Авто-чистка: удалено " + result.deleted +
        ", освобождено " + formatBytes(result.freedBytes) +
        (result.failed ? ", не удалось " + result.failed : "") +
        (result.generationChanged ? ", остановлена сменой хранилища" : "") +
        (result.stopped ? ", выключена пользователем" : ""))
      if (result.deleted) {
        setCleanupMessage("Авто-чистка мусора: удалено объектов " +
          result.deleted + ", освобождено " +
          formatBytes(result.freedBytes) + ".")
        getStorageStats().then(setCloudStats).catch(() => {})
      }
      if (!result.generationChanged && !result.stopped && !result.failed)
        saveState({ lastFinishedAt: Date.now() })
    } catch (error) {
      logDiag("error", "Авто-чистка: " + (error as Error).message)
    } finally {
      autoGcRunningRef.current = false
    }
  }

  useEffect(() => {
    const first = setTimeout(() => void tryAutoGc(), 20_000)
    const timer = setInterval(() => void tryAutoGc(), 60_000)
    return () => { clearTimeout(first); clearInterval(timer) }
    // tryAutoGc читает всё из ref-ов, подписка одна на монтирование.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function collectGarbage() {
    if (!sessionRef.current.v2?.manifestId) {
      setError("Нет активного облачного манифеста.")
      return
    }
    if (!(await confirmDialog({
      title: "Сборка мусора",
      message: "Удаление необратимо. Сначала синхронизируйте все устройства: " +
        "их неотправленные правки и вложения могут быть удалены.",
      confirmLabel: "Все синхронизированы, удалить",
      danger: true
    }))) return

    setBusy(true)
    setError("")
    setCleanupMessage("Считаю объекты в облаке…")

    // Пачки по 10 в deleteBatches: бесплатный воркер даёт 50
    // подзапросов на вызов, объект — это DELETE в KV и Koofr.
    let deleted = 0
    let skipped = 0
    let failed = 0
    let freedBytes = 0
    let confirmed = false

    try {
      // План пересчитывается, если другое устройство опубликовало
      // новый манифест посреди чистки: уже удалённое не откатываем,
      // остаток считаем от свежего состояния, а не отменяем всё.
      for (let replan = 0; replan < 6; replan++) {
        const current = sessionRef.current
        if (!current.v2?.manifestId) {
          throw new Error("Нет активного облачного манифеста.")
        }
        const { objects } = await listObjects()
        // 1.0.31: fail closed — нечитаемая точка останавливает
        // чистку до первого удаления.
        const { ids: protectedIds } =
          await restorePointProtectedIds(current.key)
        const plan = findOrphans(
          current.v2, current.vault, objects, protectedIds)

        if (!plan.deleteIds.length) {
          setCleanupMessage(deleted
            ? "Готово. Удалено объектов: " + deleted +
              ", освобождено " + formatBytes(freedBytes) +
              (skipped ? ", пропущено: " + skipped : "") +
              (failed ? ", не удалось: " + failed +
                " (повторите сборку мусора)" : "") + "."
            : "Мусора не найдено: все объекты живые.")
          getStorageStats().then(setCloudStats).catch(() => {})
          return
        }

        if (!confirmed) {
          if (!(await confirmDialog({
            title: "Собрать мусор в облаке",
            message:
              "Найдено осиротевших объектов: " + plan.deleteIds.length +
              " (" + formatBytes(plan.bytes) + "). Удалить их из облака безвозвратно? " +
              "Живые заметки, вложения, файлы и история версий не затрагиваются. " +
              "Чистка идёт маленькими пачками и может занять время.",
            confirmLabel: "Удалить мусор",
            danger: true
          }))) {
            setCleanupMessage("")
            return
          }
          confirmed = true
        }

        const result = await deleteBatches(
          plan.deleteIds, current.v2.generation,
          (done, waveDeleted) => setCleanupMessage(
            "Удаляю мусор: " + (deleted + waveDeleted) + " удалено, " +
            done + " / " + plan.deleteIds.length + " в этой волне…"))
        deleted += result.deleted
        skipped += result.skipped
        failed += result.failed
        freedBytes += result.freedBytes
        const generationChanged = result.generationChanged

        if (!generationChanged) {
          setCleanupMessage(
            "Удалено объектов: " + deleted +
            ", освобождено " + formatBytes(freedBytes) +
            (skipped ? ", пропущено: " + skipped : "") +
            (failed ? ", не удалось: " + failed +
              " (повторите сборку мусора)" : "") + "."
          )
          getStorageStats().then(setCloudStats).catch(() => {})
          return
        }

        // Другое устройство сохранило посреди чистки. Подтягиваем
        // свежее состояние и пересчитываем план; локальные
        // неотправленные правки при этом не затираем.
        if (writing.current || pendingRef.current ||
            Boolean(conflictRef.current) || openEditorRef.current) {
          throw new Error(
            "Хранилище изменилось на другом устройстве. Уже удалено " +
            "объектов: " + deleted + ". Завершите синхронизацию и " +
            "запустите сборку мусора ещё раз."
          )
        }
        setCleanupMessage(
          "Другое устройство сохранило изменения, пересчитываю план…"
        )
        const before = sessionRef.current
        const remote = await loadRemoteState(before.key, before.envelope.vaultId)
        if (sessionRef.current !== before || pendingRef.current) {
          throw new Error("Во время чистки появились правки. " +
            "Запустите сборку мусора ещё раз.")
        }
        setLocalSession({
          ...before,
          vault: remote.vault,
          v2: remote.state,
          envelope: { ...current.envelope, revision: remote.generation }
        })
      }
      throw new Error(
        "Хранилище меняется быстрее, чем идёт чистка. Уже удалено " +
        "объектов: " + deleted + ". Запустите сборку мусора ещё раз."
      )
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось собрать мусор."
      )
    } finally {
      setBusy(false)
    }
  }

  async function verifyVault() {
    setBusy(true)
    setError("")
    try {
      const result = await checkVault(sessionRef.current, (done, total) =>
        setDataTask("Проверка: " + done + " / " + total))
      await alertDialog(result.broken.length
        ? "Повреждено или недоступно объектов: " + result.broken.length + " из " + result.total +
          ". Ничего не чистите, пока не разберётесь: сначала сделайте резервную копию."
        : "Все объекты на месте и расшифровываются: " + result.total,
        "Проверка хранилища")
    } catch (e) {
      setError(e instanceof Error ? e.message : "Проверка не удалась.")
    } finally {
      setDataTask("")
      setBusy(false)
    }
  }

  async function makeBackup() {
    setBusy(true)
    setError("")

    try {
      const hydrated = await hydrateVault(session, vault, {
        includeDeleted: true,
        onProgress: (done, total) => setDataTask(
          total
            ? "Загрузка вложений для копии: " + done + " / " + total
            : ""
        )
      })
      let backupVerified = true
      let backupWarning = ""
      try {
        const fresh = await encryptVault(session, hydrated)
        backup(fresh.envelope)
      } catch (err) {
        // Если база превышает лимит 16 МиБ одного .muninn файла —
        // автоматически собираем пообъектный зашифрованный .muninn.zip.
        if (err instanceof Error && /16|размер|лимит|size|limit/i.test(err.message)) {
          setDataTask("Упаковка пообъектного E2EE-архива .muninn.zip…")
          const result = await backupChunkedZip(
            session, hydrated, (stage, done, total) =>
              setDataTask(stage + ": " + done + " / " + total))
          backupVerified = result.verified
          if (!result.verified)
            backupWarning = "Экспорт предложен для скачивания, но " +
              "копия не проверена: " + (result.reason ?? "архив не читается") +
              " Отметка о резервной копии не поставлена." 
        } else {
          throw err
        }
      }
      // 1.0.30: отметка только для проверенной копии.
      if (backupVerified) markBackupDownloaded()
      if (backupWarning)
        await alertDialog(backupWarning, "Резервная копия")
      const damaged = session.v2?.damaged?.length ?? 0
      if (damaged) {
        await alertDialog("Копия неполная: не вошли повреждённые заметки (" +
          damaged + "). Не удаляйте ничего из облака.", "Резервная копия")
      }
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Ошибка резервной копии."
      )
    } finally {
      setDataTask("")
      setBusy(false)
    }
  }

  async function makeExport() {
    if (!(await confirmDialog({
      title: "Незашифрованный экспорт",
      message: "ZIP содержит незашифрованные заметки и изображения. Любой, у кого окажется файл, сможет их прочитать. Продолжить?",
      confirmLabel: "Скачать ZIP",
      danger: true
    }))) {
      return
    }

    setBusy(true)
    setError("")

    try {
      const hydrated = await hydrateVault(session, vault, {
        onProgress: (done, total) => setDataTask(
          total
            ? "Загрузка вложений для экспорта: " + done + " / " + total
            : ""
        )
      })
      exportObsidian(hydrated)
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Ошибка создания ZIP."
      )
    } finally {
      setDataTask("")
      setBusy(false)
    }
  }

  return {
    cloudStats,
    cleanupMessage,
    dataTask,
    imagesBytes,
    size,
    imagesCount,
    trashBytes,
    performRekey,
    reportGarbage,
    collectGarbage,
    autoGcEnabled,
    setAutoGcEnabled,
    verifyVault,
    makeBackup,
    makeExport
  }
}
