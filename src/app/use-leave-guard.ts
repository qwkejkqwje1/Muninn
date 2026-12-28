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
  trusted, minutes, writing, unsavedRef, lock, editor
}: Deps) {
  useEffect(() => {
    // Доверенное устройство не блокируется по таймеру: блокировка
    // перезагрузкой тут же вошла бы снова, а толку не дала бы.
    if (trusted) return

    let last = Date.now()

    const activity = () => {
      if (Date.now() - last >= minutes * 60000) {
        if (!writing.current) lock()
        return
      }

      last = Date.now()
    }

    const check = () => {
      if (
        Date.now() - last >= minutes * 60000 &&
        !writing.current
      ) {
        lock()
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
  }, [minutes, lock, trusted, writing])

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
