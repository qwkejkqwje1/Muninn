import { useEffect } from "react"
import type { Session } from "../../core/crypto"
import {
  quarantinePending, restorePendingResult
} from "../../core/queue"
import { backgroundPaused } from "../../core/quota"
import { logDiag } from "../../core/diag-log"
import { useSyncPull } from "../../use-sync"
import { useInbox } from "./use-inbox"
import { useVaultStore } from "./use-vault-store"

// Когда синхронизировать: запуск, сеть, фокус вкладки, таймеры.
type Deps =
  Pick<ReturnType<typeof useVaultStore>,
    "pullRemote" | "sessionRef" | "pendingRef" | "setSyncInfo" |
    "retryPending" | "publishWidgetFeed" |
    "registerThisDevice" | "awaitingOfferRef" | "setError" |
    "finishRestore" | "markQueueRestoreFailed"> &
  Pick<ReturnType<typeof useInbox>,
    "pullInbox"> &
  {
    initial: Session
  }

export function useSyncLifecycle({
  pullRemote, sessionRef, initial, pendingRef, setSyncInfo,
  retryPending, publishWidgetFeed, registerThisDevice,
  pullInbox, awaitingOfferRef, setError, finishRestore,
  markQueueRestoreFailed
}: Deps) {
  useSyncPull(pullRemote, () =>
    sessionRef.current.v2?.generation ?? 0)

  // Восстановление офлайн-очереди после перезапуска: дельта
  // расшифровывается ключом уже разблокированного хранилища и
  // применяется поверх свежезагруженного состояния (legacy-снимок
  // возвращается целиком), затем предлагается к отправке.
  useEffect(() => {
    let cancelled = false

    restorePendingResult(initial.key, initial.vault.id, {
      vault: initial.vault,
      v2: initial.v2
    })
      .then(result => {
        if (cancelled) return
        if (result.status === "unreadable") {
          // Ключ сменили на другом устройстве, а здесь были
          // неотправленные правки: они не применены и не стёрты,
          // байты очереди сохранены в карантине на устройстве.
          setError(
            "Неотправленные правки этого устройства не удалось " +
            "прочитать: ключ хранилища, видимо, сменили на другом " +
            "устройстве. Восстановить эти правки без старого ключа " +
            "нельзя — они не применены. Зашифрованная очередь " +
            "сохранена на устройстве отдельно как след, но не как " +
            "способ восстановления. Проверьте заметки вручную; " +
            "перед ротацией ключа обязательно синхронизируйте все " +
            "устройства и дождитесь отправки правок с каждого.")
          return
        }
        if (result.status !== "restored") return
        const snapshot = result.value
        if (snapshot.vault.id !== initial.vault.id) return

        finishRestore(snapshot)
        setSyncInfo({
          kind: "pending",
          changed: snapshot.changed
        })
        void retryPending()
      })
      .catch(async error => {
        // 1.0.23: старую очередь сразу в карантин и работаем
        // дальше: офлайн-сохранение не должно умирать до
        // перезапуска. Блокируем запись только если карантин
        // тоже не удался.
        const moved = await quarantinePending(initial.vault.id)
          .catch(() => -1)
        if (moved < 0) markQueueRestoreFailed()
        logDiag("error", "Не удалось прочитать офлайн-очередь: " +
          String(error instanceof Error ? error.message : error))
        if (!cancelled) setError(moved < 0
          ? "Не удалось прочитать офлайн-очередь этого устройства " +
            "и отложить её в карантин: неотправленные правки могли " +
            "не восстановиться. Проверьте заметки; запись новых " +
            "правок на устройство будет повторять карантин и " +
            "возобновится, как только он удастся."
          : "Не удалось прочитать офлайн-очередь этого устройства: " +
            "она отложена в карантин на устройстве, неотправленные " +
            "правки могли не восстановиться. Проверьте заметки; " +
            "новые правки сохраняются как обычно.")
      })
      .then(() => { if (!cancelled) finishRestore() })
      .then(() => pullRemote())
      .catch(() => {})
      // Фид виджета при открытии: хэш в памяти пуст, поэтому одна
      // публикация освежает фид, даже если задачи менял старый
      // клиент без виджета.
      .then(() => publishWidgetFeed(
        sessionRef.current.vault,
        sessionRef.current.v2?.generation ?? 0))
      .catch(() => {})

    registerThisDevice()

    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Автоповтор очереди и забор входящего API: при запуске, возврате сети и фокусе вкладки.
  useEffect(() => {
    void pullInbox().catch(() => {})

    let lastInbox = Date.now()
    const retry = () => {
      if (backgroundPaused()) return
      if (!awaitingOfferRef.current) void retryPending()
      // Ящик опрашиваем не чаще раза в 5 минут: каждый запрос читает D1.
      // С подключённым расширением команды забираются раз в минуту.
      const every = sessionRef.current.vault.widgetKey ? 55000 : 300000
      if (Date.now() - lastInbox < every) return
      lastInbox = Date.now()
      void pullInbox().catch(() => {})
    }
    const visible = () => {
      if (document.visibilityState === "visible") retry()
    }

    window.addEventListener("online", retry)
    document.addEventListener("visibilitychange", visible)
    const timer = window.setInterval(retry, 60000)

    return () => {
      window.removeEventListener("online", retry)
      document.removeEventListener("visibilitychange", visible)
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
}
