import { type Dispatch, type SetStateAction, useEffect } from "react"
import { useEditorTabs } from "./use-editor-tabs"
import { useNavigation } from "./use-navigation"
import { useNoteActions } from "./use-note-actions"

// Клавиши всего приложения: Ctrl+K, Alt+←/→, «/», N.
type Deps =
  Pick<ReturnType<typeof useEditorTabs>,
    "goBack" | "goForward"> &
  Pick<ReturnType<typeof useNavigation>,
    "searchRef"> &
  Pick<ReturnType<typeof useNoteActions>,
    "create"> &
  {
    setPaletteOpen: Dispatch<SetStateAction<boolean>>
    paletteOpen: boolean
    setHelpOpen: Dispatch<SetStateAction<boolean>>
  }

export function useAppShortcuts({
  setPaletteOpen, goBack, goForward, paletteOpen, searchRef, create, setHelpOpen
}: Deps) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyK") {
        e.preventDefault()
        setPaletteOpen(open => !open)
        return
      }
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault()
        goBack()
        return
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault()
        goForward()
        return
      }
      const el = e.target as HTMLElement | null
      const inField = Boolean(
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable ||
          el.closest?.(".cm-editor"))
      )
      if (inField || paletteOpen) return

      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        setHelpOpen(true)
      } else if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        searchRef.current?.focus()
      } else if (
        (e.key === "n" || e.key === "N" || e.key === "т" || e.key === "Т") &&
        !e.ctrlKey && !e.metaKey && !e.altKey
      ) {
        e.preventDefault()
        create()
      }
    }

    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  // Без списка зависимостей: create() замыкает открытую папку, и
  // старая подписка клала заметку в прежнюю.
  })
}
