import { useEffect, useRef, useState } from "react"
import { useRegisterSW } from "virtual:pwa-register/react"

import {
  hasUnsavedQuickInput,
  shouldAutoUpdate,
  subscribeUnsavedQuickInput
} from "../core/update-policy"

// Момент открытия приложения: автообновление разрешено только
// в первые секунды после него (см. update-policy).
const PAGE_OPENED_AT = Date.now()
const AUTO_UPDATE_MARK = "muninn-auto-update-at"

function lastAutoUpdateAt(): number | null {
  try {
    const raw = window.sessionStorage.getItem(AUTO_UPDATE_MARK)
    const value = raw === null ? NaN : Number(raw)
    return Number.isFinite(value) ? value : null
  } catch {
    return null
  }
}

function markAutoUpdate(now: number) {
  try {
    window.sessionStorage.setItem(AUTO_UPDATE_MARK, String(now))
  } catch {
    // Без sessionStorage просто не будет защиты от цикла;
    // баннер ниже всё равно останется запасным путём.
  }
}

// Обновление PWA: при открытии приложения новая версия применяется
// сама (0.6.20, просьба владельца после застрявшего в кэше лимита
// импорта 256 МиБ). Посреди работы интерфейс молча не подменяется:
// показывается баннер. Проверка — при регистрации, каждый час
// и при возвращении вкладки в фокус.
export default function UpdateBanner() {
  const cleanupRef = useRef<(() => void) | undefined>(undefined)
  const interactedRef = useRef(false)
  const [autoUpdating, setAutoUpdating] = useState(false)
  // Переоценка автообновления, когда быстрый ввод сохранили/очистили.
  const [, setQuickInputTick] = useState(0)
  useEffect(
    () => subscribeUnsavedQuickInput(
      () => setQuickInputTick(tick => tick + 1)),
    []
  )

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
      const timer = window.setInterval(check, 15 * 60 * 1000)
      document.addEventListener("visibilitychange", check)
      window.addEventListener("focus", check)
      window.addEventListener("online", check)

      cleanupRef.current = () => {
        window.clearInterval(timer)
        document.removeEventListener("visibilitychange", check)
        window.removeEventListener("focus", check)
        window.removeEventListener("online", check)
      }
    },
    onRegisterError() {
      // Без service worker приложение просто работает как сайт.
    }
  })

  useEffect(() => () => cleanupRef.current?.(), [])

  // Любое действие владельца отменяет автообновление: дальше
  // только баннер, чтобы не потерять несохранённый ввод.
  useEffect(() => {
    const mark = () => {
      interactedRef.current = true
    }
    window.addEventListener("pointerdown", mark, true)
    window.addEventListener("keydown", mark, true)
    window.addEventListener("wheel", mark, true)
    window.addEventListener("touchstart", mark, true)
    return () => {
      window.removeEventListener("pointerdown", mark, true)
      window.removeEventListener("keydown", mark, true)
      window.removeEventListener("wheel", mark, true)
      window.removeEventListener("touchstart", mark, true)
    }
  }, [])

  useEffect(() => {
    if (!needRefresh || autoUpdating) return
    const now = Date.now()
    if (
      shouldAutoUpdate({
        now,
        openedAt: PAGE_OPENED_AT,
        interacted: interactedRef.current,
        hasUnsavedQuickInput: hasUnsavedQuickInput(),
        lastAutoUpdateAt: lastAutoUpdateAt()
      })
    ) {
      markAutoUpdate(now)
      setAutoUpdating(true)
      void updateServiceWorker(true)
    }
  }, [needRefresh, autoUpdating, updateServiceWorker])

  if (autoUpdating) {
    return (
      <aside className="update-banner" role="status">
        <span>Обновляю Muninn до новой версии…</span>
      </aside>
    )
  }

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
