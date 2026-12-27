import { useState, useMemo, useEffect, useRef } from "react"
import { alertDialog, confirmDialog } from "../components/ConfirmDialog"
import { hydrateVault } from "../core/attachment-cache"
import {
  type CloudStorageStats, getStorageStats, publishRekey, listObjects,
  cleanupObjects, CloudError, disconnectCloud, getHead2
} from "../core/cloud-client"
import { rekeyEnvelope, rotateVaultKey, encryptVault } from "../core/crypto"
import { clearFastSnapshot, saveFastSnapshot } from "../core/fast-cache"
import type { Vault } from "../core/models"
import { findOrphans } from "../core/orphans"
import { buildGcReport, type GcReport } from "../core/gc-report"
import { logDiag } from "../core/diag-log"
import { backup, backupChunkedZip, exportObsidian } from "../core/portable"
import { markBackupDownloaded } from "../core/backup-reminder"
import { clearPending } from "../core/queue"
import { base64PayloadBytes, formatBytes } from "../core/storage-usage"
import { clearTrust, rememberDevice } from "../core/trust"
import { checkVault } from "../core/vault-check"
import {
  updateHeaderV2, persistV2, reencryptHistory, loadRemoteState,
  headerDigestOfEnvelope
} from "../core/vault-v2"
import { rewrapVaultKeys } from "../core/rotation-keys"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"

// Обслуживание хранилища: объём, мусор, проверка, копии, смена ключа.
type Deps =
  Pick<ReturnType<typeof useVaultStore>,
    "vault" | "withWriting" | "sessionRef" | "setLocalSession" |
    "deviceRef" | "pendingRef" | "setError" | "setBusy" | "writing" |
    "conflictRef" | "session"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "editor"> &
  {
    trusted: boolean
  }

export function useMaintenance({
  vault, editor, withWriting, sessionRef, setLocalSession, deviceRef,
  pendingRef, trusted, setError, setBusy, writing, conflictRef, session
}: Deps) {
  const [cloudStats, setCloudStats] = useState<CloudStorageStats | null>(null)

  const [cleanupMessage, setCleanupMessage] = useState("")
  const [dataTask, setDataTask] = useState("")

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
    const current = sessionRef.current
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
      const { envelope: sealed, headerDigest } =
        await updateHeaderV2(current, nextEnvelope)
      setLocalSession({ ...current, envelope: sealed, headerDigest })
      return recovery
    }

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
    // Сами ключи не меняются, конфиг Pogodel продолжает работать.
    const rewrappedVault = await rewrapVaultKeys(
      current.key, rotated.key, strippedVault)
    const persisted = await persistV2(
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
      (expected, manifestId, generation) =>
        publishRekey(expected, manifestId, generation,
          rotated.envelope, revokeAccess)
    )
    persisted.headerDigest =
      await headerDigestOfEnvelope(rotated.envelope)
    setLocalSession(persisted)
    // Очередь под старым ключом новым не читается, а все правки
    // только что опубликованы под новым: удаляем её целиком,
    // чтобы зашифрованные заметки не остались на устройстве.
    await clearPending(persisted.vault.id).catch(() => {})
    pendingRef.current = false
    await clearFastSnapshot()
    if (revokeAccess) {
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
          vault: persisted.vault,
          v2: persisted.v2,
          savedAt: Date.now()
        })
      }
    }
    return recovery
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
      const report = buildGcReport(current.v2, current.vault, objects)
      logDiag("info", `Отчёт о мусоре: объектов ${report.total.count}, ` +
        `кандидатов ${report.candidates.length}`)
      return report
    } catch (error) {
      logDiag("error", "Отчёт о мусоре: " + (error as Error).message)
      throw error
    }
  }

  async function collectGarbage() {
    if (!sessionRef.current.v2?.manifestId) {
      setError("Нет активного облачного манифеста.")
      return
    }

    setBusy(true)
    setError("")
    setCleanupMessage("Считаю объекты в облаке…")

    // Пачка маленькая: бесплатный воркер даёт 50 подзапросов на
    // вызов, объект — это DELETE в KV и Koofr. Пачки по 500
    // падали на сервере в 500, и мусор не удалялся вообще.
    const BATCH = 10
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
        const plan = findOrphans(current.v2, current.vault, objects)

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

        let generationChanged = false
        for (let i = 0; i < plan.deleteIds.length; i += BATCH) {
          try {
            const result = await cleanupObjects(
              plan.deleteIds.slice(i, i + BATCH),
              current.v2.generation
            )
            deleted += result.deleted
            skipped += result.skipped
            failed += result.failed ?? 0
            freedBytes += result.freedBytes
          } catch (e) {
            if (e instanceof CloudError &&
                e.code === "REVISION_CONFLICT") {
              generationChanged = true
              break
            }
            throw e
          }
          setCleanupMessage(
            "Удаляю мусор: " + deleted + " удалено, " +
            Math.min(i + BATCH, plan.deleteIds.length) +
            " / " + plan.deleteIds.length + " в этой волне…"
          )
        }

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
        const remote = await loadRemoteState(current.key)
        setLocalSession({
          ...current,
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
      try {
        const fresh = await encryptVault(session, hydrated)
        backup(fresh.envelope)
      } catch (err) {
        // Если база превышает лимит 16 МиБ одного .muninn файла —
        // автоматически собираем пообъектный зашифрованный .muninn.zip.
        if (err instanceof Error && /16|размер|лимит|size|limit/i.test(err.message)) {
          setDataTask("Упаковка пообъектного E2EE-архива .muninn.zip…")
          await backupChunkedZip(session, hydrated, (stage, done, total) =>
            setDataTask(stage + ": " + done + " / " + total))
        } else {
          throw err
        }
      }
      markBackupDownloaded()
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
    verifyVault,
    makeBackup,
    makeExport
  }
}
