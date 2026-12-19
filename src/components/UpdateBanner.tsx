import { useEffect, useRef } from "react"
import { useRegisterSW } from "virtual:pwa-register/react"

// Управляемое обновление PWA: новая версия не подменяет интерфейс
// молча, а показывает баннер. Проверка — при регистрации, каждый
// час и при возвращении вкладки в фокус.
export default function UpdateBanner() {
  const cleanupRef = useRef<(() => void) | undefined>(undefined)

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return

      const check = () => {
        if (!document.hidden) {
          void registration.update().catch(() => {})
        }
      }

      check()
      const timer = window.setInterval(check, 60 * 60 * 1000)
      document.addEventListener("visibilitychange", check)

      cleanupRef.current = () => {
        window.clearInterval(timer)
        document.removeEventListener("visibilitychange", check)
      }
    },
    onRegisterError() {
      // Без service worker приложение просто работает как сайт.
    }
  })

  useEffect(() => () => cleanupRef.current?.(), [])

  if (!needRefresh) return null

  return (
    <aside className="update-banner" role="status">
      <span>Доступна новая версия Muninn</span>
      <button
        type="button"
        className="primary"
        onClick={() => void updateServiceWorker(true)}
      >
        Обновить
      </button>
      <button
        type="button"
        onClick={() => setNeedRefresh(false)}
      >
        Позже
      </button>
    </aside>
  )
}
