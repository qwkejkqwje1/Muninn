import { clearLinkPreviews } from "./core/link-preview"
import { clearPublicLinks } from "./core/external"
import { useState, useEffect } from "react"
import { deferred } from "./components/lazy"
import Unlock from "./components/Unlock"
import {
  CloudError, deleteDevice, disconnectCloud, onAccessRevoked
} from "./core/cloud-client"
import type { Session, Envelope } from "./core/crypto"
import { deviceIdentity as thisDevice } from "./core/devices"
import { loadFastSnapshot, saveFastSnapshot, clearFastSnapshot } from "./core/fast-cache"
import { clearObjectCache } from "./core/object-cache"
import { loadTrust, clearTrust, rememberDevice } from "./core/trust"
import { loadHeaderWithDigest, openV2WithKey } from "./core/vault-v2"
import { trustWraps } from "./core/wraps"

// Запуск: вход на доверенном устройстве или экран разблокировки.
// Само рабочее пространство — в app/Workspace.tsx, отдельным
// чанком: экран входа не тянет весь интерфейс в стартовый бандл.
const Workspace = deferred(() =>
  import("./app/Workspace").then(m => m.default))
// Публичный снимок /?public=… обрабатывается в main.tsx до
// CloudAccess и SingleTabGate — здесь только само хранилище.
export default function App() {
  const [session, setSession] =
    useState<Session | null>(null)

  const [existing, setExisting] =
    useState<Envelope | null>(null)
  // 1.0.7: хэш заголовка при загрузке — CAS смены пароля/recovery.
  const [existingDigest, setExistingDigest] =
    useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [fatal, setFatal] = useState("")
  // Доверенное устройство: вход прошёл без ввода данных.
  const [trusted, setTrusted] = useState(false)

  useEffect(() => {
    if (!window.isSecureContext || !crypto.subtle) {
      setFatal("Требуется HTTPS или localhost.")
      return
    }

    let cancelled = false

    ;(async () => {
      // 1. Мгновенный старт (<100 мс) из зашифрованного локального снимка
      // доверенного устройства — без 5–10-секундного ожидания на экране «Muninn…».
      const trust = await loadTrust().catch(() => null)
      if (trust) {
        const cached = await loadFastSnapshot(trust.key, trust.vaultId)
        if (cached && !cancelled) {
          setExisting(cached.header)
          setSession({
            key: trust.key,
            envelope: {
              ...cached.header,
              revision: cached.v2.generation
            },
            vault: cached.vault,
            v2: cached.v2,
            headerDigest: cached.headerDigest
          })
          setTrusted(true)
          setLoading(false)
          return
        }
      }

      // 2. Холодный старт: обычная загрузка из облака.
      const loaded = await loadHeaderWithDigest()
      if (cancelled) return
      const header = loaded?.header ?? null
      setExisting(header)
      setExistingDigest(loaded?.digest ?? null)
      if (!header || !trust || trust.vaultId !== header.vaultId) return

      try {
        const opened = await openV2WithKey(header, trust.key, loaded?.digest)
        if (cancelled) return
        setSession(opened)
        setTrusted(true)
        if (opened.v2) {
          void saveFastSnapshot(opened.key, {
            header: opened.envelope,
            headerDigest: opened.headerDigest,
            vault: opened.vault,
            v2: opened.v2,
            savedAt: Date.now()
          })
        }
      } catch (failure) {
        if (
          failure instanceof DOMException ||
          (failure instanceof CloudError &&
            (failure.status === 401 || failure.status === 403))
        ) {
          await clearTrust()
          await clearFastSnapshot()
          clearPublicLinks()
        }
      }
    })()
      .catch(() => {
        if (!cancelled) {
          setFatal(
            "Не удалось загрузить облачное хранилище. " +
            "Проверьте интернет и обновите страницу."
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [])

  // 1.0.6: отзыв устройства закрывает уже открытое приложение,
  // а не только останавливает синхронизацию. Подписка только при
  // открытой сессии: 401 главного ключа на экране входа и сетевые
  // сбои сюда не попадают. Зашифрованную очередь правок не трогаем:
  // после повторного входа она применится или уйдёт в карантин.
  useEffect(() => {
    if (!session) return
    let closing = false
    return onAccessRevoked(() => {
      if (closing) return
      closing = true
      document.documentElement.style.visibility = "hidden"
      // 1.0.7: сессию сбрасываем до перезагрузки — даже если
      // reload по какой-то причине не случится, расшифрованных
      // данных в UI не останется. Флаг отзыва в cloud-client уже
      // выставлен, beforeunload редактора reload не заблокирует.
      setSession(null)
      setExisting(null)
      setExistingDigest(null)
      disconnectCloud()
      // Реестр публичных ссылок содержит ключи расшифровки открытым
      // текстом: при отзыве устройства он не должен переживать сессию.
      clearPublicLinks()
      void Promise.allSettled([
        clearTrust(), clearFastSnapshot(),
        clearObjectCache(), clearLinkPreviews()
      ]).finally(() => location.reload())
    })
  }, [session])

  if (fatal) {
    return <main className="gate">{fatal}</main>
  }

  if (loading) {
    return <main className="gate">Muninn…</main>
  }

  if (!session) {
    return (
      <Unlock
        existing={existing}
        existingDigest={existingDigest}
        onOpen={(opened, remember) => {
          // 1.0.18 (C): вход по паролю/recovery подтверждает
          // обёртки: отпечаток обновляем, иначе предупреждение о
          // чужом пароле повторялось при каждом запуске.
          trustWraps(opened.envelope)
          setSession(opened)
          if (remember) {
            void rememberDevice(opened).then(ok => {
              setTrusted(ok)
              if (ok && opened.v2) {
                void saveFastSnapshot(opened.key, {
                  header: opened.envelope,
                  headerDigest: opened.headerDigest,
                  vault: opened.vault,
                  v2: opened.v2,
                  savedAt: Date.now()
                })
              }
            })
          }
        }}
      />
    )
  }

  return (
    <Workspace
      initial={session}
      trusted={trusted}
      lock={async () => {
        // Доверенное устройство: «выйти» = забыть его и отозвать токен,
        // иначе перезагрузка сразу вошла бы снова.
        if (trusted) {
          await deleteDevice(thisDevice().id).catch(() => {})
          await clearTrust()
        }
        await clearFastSnapshot()
        await clearObjectCache()
        await clearLinkPreviews()
        // Ключи публичных ссылок в localStorage не переживают блокировку.
        clearPublicLinks()
        document.documentElement.style.visibility = "hidden"
        location.reload()
      }}
    />
  )
}
