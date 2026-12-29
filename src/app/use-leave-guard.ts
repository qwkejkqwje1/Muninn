import { useEffect } from "react"
import { isAccessRevokedClosing } from "../core/cloud-client"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"
import { usePreferences } from "./use-preferences"

// Автоблокировка по бездействию и защита от закрытия вкладки с черновиком.
type Deps =
  Pick<ReturnType<typeof usePreferences>,
    "minutes"> &
  Pick<ReturnType<typeof useVaultStore>,
    "writing" | "unsavedRef"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "editor"> &
  {
    trusted: boolean
    lock: () => void | Promise<void>
    // 1.0.32 (В3): PIN-блокировка доверенного устройства.
    pinMinutes?: number
    pinLock?: () => void
  }

// 1.0.7: блокировать уход только ради черновика/записи, но не
// при отзыве доступа: закрытие приложения важнее черновика,
// несохранённый текст редактора при внешнем отзыве теряется
// (принятая цена, закоммиченное спасает очередь правок).
export function shouldBlockLeave(
  editor: unknown, writing: boolean
): boolean {
  return !isAccessRevokedClosing() && Boolean(editor || writing)
}

export function useLeaveGuard({
  trusted, minutes, writing, unsavedRef, lock, editor,
  pinMinutes = 0, pinLock
}: Deps) {
  useEffect(() => {
    // Доверенное устройство полной блокировкой по таймеру не
    // закрывается: перезагрузка тут же вошла бы снова. Если
    // владелец задал PIN и таймер (В3) — экран закрывается PIN-ом.
    if (trusted && !(pinMinutes > 0 && pinLock)) return
    const effectiveMinutes = trusted ? pinMinutes : minutes
    const effectiveLock = trusted ? pinLock! : lock

    let last = Date.now()

    const activity = () => {
      if (Date.now() - last >= effectiveMinutes * 60000) {
        if (!writing.current) effectiveLock()
        return
      }

      last = Date.now()
    }

    const check = () => {
      if (
        Date.now() - last >= effectiveMinutes * 60000 &&
        !writing.current
      ) {
        effectiveLock()
      }
    }

    const events = [
      "pointerdown",
      "keydown",
      "touchstart",
      "wheel"
    ]

    events.forEach(name =>
      window.addEventListener(name, activity)
    )

    document.addEventListener("visibilitychange", check)
    window.addEventListener("pageshow", check)

    const timer = window.setInterval(check, 5000)

    return () => {
      clearInterval(timer)

      events.forEach(name =>
        window.removeEventListener(name, activity)
      )

      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("pageshow", check)
    }
  }, [minutes, lock, trusted, writing, pinMinutes, pinLock])

  useEffect(() => {
    const block = (e: BeforeUnloadEvent) => {
      if (shouldBlockLeave(editor, writing.current || unsavedRef.current)) {
        e.preventDefault()
        e.returnValue = ""
      }
    }

    window.addEventListener("beforeunload", block)

    return () => window.removeEventListener(
      "beforeunload",
      block
    )
  }, [editor, writing, unsavedRef])
}
