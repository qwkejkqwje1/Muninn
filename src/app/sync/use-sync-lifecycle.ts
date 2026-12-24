import { useEffect } from "react"
import type { Session } from "../../core/crypto"
import { restorePending } from "../../core/queue"
import { backgroundPaused } from "../../core/quota"
import { useSyncPull } from "../../use-sync"
import { useInbox } from "./use-inbox"
import { useVaultStore } from "./use-vault-store"

// Когда синхронизировать: запуск, сеть, фокус вкладки, таймеры.
type Deps =
  Pick<ReturnType<typeof useVaultStore>,
    "pullRemote" | "sessionRef" | "pendingRef" | "setSyncInfo" |
    "setLocalSession" | "retryPending" | "publishWidgetFeed" |
    "registerThisDevice" | "awaitingOfferRef"> &
  Pick<ReturnType<typeof useInbox>,
    "pullInbox"> &
  {
    initial: Session
  }

export function useSyncLifecycle({
  pullRemote, sessionRef, initial, pendingRef, setSyncInfo,
  setLocalSession, retryPending, publishWidgetFeed, registerThisDevice,
  pullInbox, awaitingOfferRef
}: Deps) {
  useSyncPull(pullRemote, () =>
    sessionRef.current.v2?.generation ?? 0)

  // Восстановление офлайн-очереди после перезапуска: дельта
  // расшифровывается ключом уже разблокированного хранилища и
  // применяется поверх свежезагруженного состояния (legacy-снимок
  // возвращается целиком), затем предлагается к отправке.
  useEffect(() => {
    let cancelled = false

    restorePending(initial.key, initial.vault.id, {
      vault: initial.vault,
      v2: initial.v2
    })
      .then(snapshot => {
        if (cancelled || !snapshot) return
        if (snapshot.vault.id !== initial.vault.id) return

        pendingRef.current = true
        setSyncInfo({
          kind: "pending",
          changed: snapshot.changed
        })
        setLocalSession({
          ...sessionRef.current,
          vault: snapshot.vault,
          v2: snapshot.base,
          envelope: {
            ...sessionRef.current.envelope,
            revision: snapshot.base.generation
          }
        })
        void retryPending()
      })
      .catch(() => {})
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
