import { useState, useEffect, useCallback } from "react"
import {
  loadPinRecord, pinLockMinutes, verifyPin
} from "../core/pin-lock"
import { useHashRoute } from "../components/use-hash-route"
import type { Session } from "../core/crypto"
import { useOcrIndex } from "../core/use-ocr-index"
import type { Page } from "./pages"
import { useInbox } from "./sync/use-inbox"
import { useSyncLifecycle } from "./sync/use-sync-lifecycle"
import { useVaultStore } from "./sync/use-vault-store"
import { useAppShortcuts } from "./use-app-shortcuts"
import { useCardRenderer } from "./use-card-renderer"
import { useEditorTabs } from "./use-editor-tabs"
import { useExtensionClip } from "./use-extension-clip"
import { useFilters } from "./use-filters"
import { useLayout } from "./use-layout"
import { useLeaveGuard } from "./use-leave-guard"
import { useMaintenance } from "./use-maintenance"
import { useNavigation } from "./use-navigation"
import { useNoteActions } from "./use-note-actions"
import { useNotesIndex } from "./use-notes-index"
import { usePreferences } from "./use-preferences"
import { useQuickCapture } from "./use-quick-capture"
import { useTaskRenderer } from "./use-task-renderer"
import { useTasks } from "./use-tasks"
import { useToast } from "./use-toast"

// Сборка состояния воркспейса из частей. Порядок вызовов хуков задаёт
// порядок эффектов и подписок на события — менять его с осторожностью.
export type WorkspaceModel = ReturnType<typeof useWorkspace>

export function useWorkspace(
  initial: Session,
  lock: () => void | Promise<void>,
  trusted: boolean
) {
  const prefs = usePreferences()
  const layoutState = useLayout()
  const store = useVaultStore(initial, trusted)
  const toasts = useToast()
  const nav = useNavigation()
  const filters = useFilters({ ...prefs, ...store, ...nav })
  const index = useNotesIndex(store.vault, store.session.key)
  const tabs = useEditorTabs({ ...layoutState, ...nav, ...index,
    vaultId: store.vault.id, vaultKey: store.session.key })

  // Пока открыт редактор, фон не трогает заметки: черновик затёр бы результат.
  useOcrIndex(store.session.vault, store.session.key, !!tabs.editor || store.busy,
    transform => store.change(transform))

  const tasks = useTasks({ ...store, ...toasts, ...index })
  const actions = useNoteActions({
    ...prefs, ...layoutState, ...store, ...toasts, ...nav, ...index, ...tabs
  })
  const maintenance = useMaintenance({ ...store, ...tabs, trusted })
  const capture = useQuickCapture({ ...store, ...toasts, ...nav, ...tabs })
  const inbox = useInbox({ ...store, ...toasts })
  useExtensionClip(store)
  const parts = {
    ...prefs, ...layoutState, ...store, ...toasts, ...nav, ...filters, ...index,
    ...tabs, ...tasks, ...actions, ...maintenance, ...capture, ...inbox
  }

  const [paletteOpen, setPaletteOpen] = useState(false)
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  useAppShortcuts({ ...parts, paletteOpen, setPaletteOpen, setHelpOpen })
  // 1.0.32 (В3): экранная блокировка. hidden — просто скрыть до
  // нажатия, pin — до ввода PIN; «забыть устройство» — отдельный
  // путь в настройках с отзывом токена.
  const [screenLock, setScreenLock] =
    useState<"none" | "hidden" | "pin">("none")
  const [pinMinutes, setPinMinutes] = useState(pinLockMinutes)
  const pinLock = useCallback(() => {
    if (loadPinRecord()) setScreenLock("pin")
  }, [])
  useLeaveGuard({ ...parts, lock, trusted, pinMinutes, pinLock })

  const { page, setPage, folder, setFolder, setQuery, setDrawer, pageRef, folderRef } = parts
  const { bulk, setSelectMode, create, openDaily, restoreListScroll, isDesktop, notesLayout } = parts

  useHashRoute(page, folder, (p, f) => {
    // popstate записи заметки: адрес раздела тот же — папку и поиск
    // не сбрасываем, редактор закроет свой обработчик выше.
    if (p === pageRef.current && f === folderRef.current) return
    go(p as Page)
    setFolder(f)
    restoreListScroll(p, f)
  })

  function go(p: Page) {
    setPage(p)
    setFolder("")
    setQuery("")
    setDrawer(false)
    bulk.clear()
    setSelectMode(false)
  }

  useSyncLifecycle({ ...parts, initial })
  const { renderCard, shareDialog } = useCardRenderer({ ...parts, go })

  // Быстрые действия со значка приложения.
  useEffect(() => {
    const action = new URLSearchParams(location.search).get("action")
    if (!action) return
    history.replaceState(null, "", location.pathname + location.hash)
    if (action === "new") create()
    else if (action === "daily") openDaily()
    else if (action === "tasks") go("tasks")
    // Однократно при открытии приложения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const { renderTask } = useTaskRenderer(parts)

  const isNotesSection = !["tasks", "graph", "settings"].includes(page)
  const useSplitPane =
    isDesktop &&
    notesLayout === "split" &&
    isNotesSection &&
    page !== "links" &&
    page !== "feed"

  const notesScopeTabs: { id: Page; label: string }[] = [
    { id: "cards", label: "Все" },
    { id: "favorites", label: "Избранное" },
    { id: "links", label: "Ссылки" },
    { id: "archive", label: "Архив" },
    { id: "trash", label: "Корзина" }
  ]

  const activeScopeId: Page =
    page === "home" || page === "cards" || page === "feed" ? "cards" : page

  return {
    ...parts,
    initial,
    lock,
    trusted,
    screenLock,
    setScreenLock,
    pinMinutes,
    setPinMinutes,
    pinLock,
    unlockPin: async (pin: string) => {
      const ok = await verifyPin(pin)
      if (ok) setScreenLock("none")
      return ok
    },
    paletteOpen,
    setPaletteOpen,
    calendarOpen,
    setCalendarOpen,
    helpOpen,
    setHelpOpen,
    go,
    renderCard,
    shareDialog,
    renderTask,
    isNotesSection,
    useSplitPane,
    notesScopeTabs,
    activeScopeId
  }
}
