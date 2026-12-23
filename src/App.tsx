import { useHashRoute } from "./components/use-hash-route"
import { closeTab as closeTabLogic, openTab as openTabLogic, pruneTabs, scrollKey } from "./core/tabs"
import { useReminders } from "./components/reminders"
import { useCardSwipe, useListKeys, useRailGestures } from "./components/shortcuts"
import { SavedSearches } from "./components/SavedSearches"
import { useOcrIndex } from "./core/use-ocr-index"
import { TaskCalendar } from "./components/TaskCalendar"
import { SidebarRail } from "./components/SidebarRail"
import { backgroundPaused } from "./core/quota"
import { setThumbKey } from "./core/lazy-thumb"
import { publishHead, publishRekey } from "./core/cloud-client"
import { clearObjectCache } from "./core/object-cache"
import {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  useDeferredValue
} from "react"

import { Home, LayoutGrid, MessageSquare, ListChecks, Star, Archive, Trash2, Settings, Plus, Search, Pin, RotateCcw, Folder, Menu, X, Link2, Waypoints, CalendarDays, CheckSquare, Clock, ArrowDownWideNarrow, ArrowUpNarrowWide, Image as ImageIcon, Pencil, Repeat, Command, SlidersHorizontal, Columns2, FileText, ChevronRight } from "lucide-react"

import type { PaletteCommand } from "./components/CommandPalette"
import { deferred } from "./components/lazy"
import { checkVault } from "./core/vault-check"
import NoteRow from "./components/NoteRow"
import NoteCard from "./components/NoteCard"
import QuickComposer from "./components/QuickComposer"
import MasonryGrid from "./components/MasonryGrid"
import SectionList from "./components/SectionList"
import {
  buildSectionList,
  isInboxNote,
  noteMatchesQuery,
  warmSearch,
  noteMatchesSection,
  parseSearchQuery
} from "./core/navigation"

import { sortNotes, noteTaskProgress, type SortField, type SortDir, type ViewMode } from "./core/note-display"

import Unlock from "./components/Unlock"
import { DAILY_FOLDER, TEMPLATES_FOLDER, dailyName, dailyTemplate, fillTemplate, findDaily, isTemplate } from "./core/templates"

import {
  type Note,
  type ImageData,
  type Vault,
  type StartPage,
  newNote,
  noteTitle,
  tasksFromNote,
  pageSchema
} from "./core/models"

import { type Session, type Envelope, encryptVault, rekeyEnvelope, rotateVaultKey, base64 } from "./core/crypto"
import {
  SEALED_PREFIX,
  generateInboxKeyPair,
  rewrapInboxKeyPair,
  unsealInboxPayload
} from "./core/inbox-crypto"
import {
  WIDGET_PREFIX,
  applyWidgetCommand,
  buildWidgetFeed,
  decryptWidgetCommand,
  encryptWidgetFeed,
  generateWidgetKey,
  rewrapWidgetKey,
  unwrapWidgetKey,
  widgetFeedHash,
  type WidgetCommand
} from "./core/widget"

import {
  loadHeader,
  loadRemoteState,
  notePayloadHash,
  openV2WithKey,
  persistV2,
  reencryptHistory,
  updateHeaderV2,
  type RemoteState
} from "./core/vault-v2"
import CloudIndicator, {
  type SyncInfo
} from "./components/CloudIndicator"
import DevicesPanel from "./components/DevicesPanel"
import {
  noteDiffFields,
  resolveConflicts,
  type ConflictChoices,
  type MergeResult
} from "./core/merge"
import {
  clearPending,
  loadPending,
  savePending
} from "./core/queue"
import { rebaseDraft, reconcile } from "./core/reconcile"
import { createWriteQueue } from "./core/write-queue"
import { logDiag } from "./core/diag-log"
import {
  deviceIdentity,
  markDeviceRegistered,
  shouldRegisterDevice
} from "./core/devices"
import { appendTaskToBody, deleteTask as deleteTaskBody, formatRepeatLabel, groupTasks, isChecklistFolder, markTasks, notesForTasks, rescheduleOverdueInNote, toggleTask as toggleTaskBody, updateTask as updateTaskBody, type TaskPatch } from "./core/tasks"

import BackendsPanel from "./components/BackendsPanel"
import { formatBytes, base64PayloadBytes } from "./core/storage-usage"
import {
  CloudError,
  ackInbox,
  deleteDevice,
  fetchInbox,
  getStorageStats,
  getHead2,
  issueWidgetToken,
  listDevices,
  putWidgetFeed,
  revokeWidgetToken,
  listObjects,
  cleanupObjects,
  registerDevice,
  type CloudStorageStats
} from "./core/cloud-client"
import RavenLogo from "./components/RavenLogo"
import { hydrateVault } from "./core/attachment-cache"
import { createThumbnailSafe } from "./core/thumbnails"
import { findOrphans } from "./core/orphans"
import { clearTrust, loadTrust, rememberDevice } from "./core/trust"
import {
  clearFastSnapshot,
  loadFastSnapshot,
  saveFastSnapshot
} from "./core/fast-cache"
import { buildCapture, formatDate } from "./core/quick-parse"
import { installImagePaste } from "./core/paste"
import { imageMarkdown } from "./core/editor/inline-images"
import { allFolderPaths } from "./core/organization/folder-ops"
import { deviceIdentity as thisDevice } from "./core/devices"
import { processImage } from "./core/image-processing"

import {
  buildFullTree,
  createFolder,
  deleteFolder,
  mergeFolderMeta,
  moveFolder,
  moveFolderInto,
  setFolderColor
} from "./core/organization/folder-ops"
import FolderDialog, {
  type FolderDialogState
} from "./components/organization/FolderDialog"
import { buildFolderTree, belongsToFolder } from "./core/organization/folders"
import { collectTagStatistics, normalizeTag, isValidTag } from "./core/organization/tags"
import { useNoteSelection, updateSelectedNotes } from "./core/organization/selection"

import {
  backup,
  backupChunkedZip,
  downloadBlob,
  exportObsidian
} from "./core/portable"

type Page =
  | StartPage
  | "favorites"
  | "archive"
  | "trash"
  | "settings"
  | "links"
  | "graph"

const navigation = [
  { id: "home", name: "Главная", icon: Home },
  { id: "cards", name: "Все заметки", icon: LayoutGrid },
  { id: "tasks", name: "Задачи", icon: ListChecks },
  { id: "links", name: "Ссылки", icon: Link2 },
  { id: "favorites", name: "Избранное", icon: Star },
  { id: "feed", name: "Лента", icon: MessageSquare },
  { id: "graph", name: "Граф", icon: Waypoints },
  { id: "archive", name: "Архив", icon: Archive },
  { id: "trash", name: "Корзина", icon: Trash2 },
  { id: "settings", name: "Настройки", icon: Settings }
] as const

const mainNavigation = navigation.slice(0, 7)
const bottomNavigation = navigation.slice(7)

const themes = ["ember", "paper", "oled"]

function readStartPage(): StartPage {
  const parsed = pageSchema.safeParse(
    localStorage.getItem("muninn.start")
  )

  return parsed.success ? parsed.data : "home"
}

const loadEditor = () => import("./components/Editor")
const Editor = deferred(() => loadEditor().then(m => m.default))
const Gallery = deferred(() => import("./components/Gallery").then(m => m.default))
const Conflicts = deferred(() => import("./components/Conflicts").then(m => m.default))
const CommandPalette = deferred(() => import("./components/CommandPalette").then(m => m.default))
const TasksView = deferred(() => import("./components/TasksView").then(m => m.TasksView))
const TaskInlineEditor = deferred(() => import("./components/TasksBoard").then(m => m.TaskInlineEditor))
const SettingsView = deferred(() => import("./components/SettingsView").then(m => m.default))
const ImportPanel = deferred(() => import("./components/ImportPanel").then(m => m.default))
const Graph = deferred(() => import("./components/Graph").then(m => m.Graph))

export default function App() {
  const [session, setSession] =
    useState<Session | null>(null)

  const [existing, setExisting] =
    useState<Envelope | null>(null)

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
            v2: cached.v2
          })
          setTrusted(true)
          setLoading(false)
          return
        }
      }

      // 2. Холодный старт: обычная загрузка из облака.
      const header = await loadHeader()
      if (cancelled) return
      setExisting(header)
      if (!header || !trust || trust.vaultId !== header.vaultId) return

      try {
        const opened = await openV2WithKey(header, trust.key)
        if (cancelled) return
        setSession(opened)
        setTrusted(true)
        if (opened.v2) {
          void saveFastSnapshot(opened.key, {
            header: opened.envelope,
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
        onOpen={(opened, remember) => {
          setSession(opened)
          if (remember) {
            void rememberDevice(opened).then(ok => {
              setTrusted(ok)
              if (ok && opened.v2) {
                void saveFastSnapshot(opened.key, {
                  header: opened.envelope,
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
        document.documentElement.style.visibility = "hidden"
        location.reload()
      }}
    />
  )
}

function Workspace({
  initial,
  lock,
  trusted
}: {
  initial: Session
  lock: () => void | Promise<void>
  trusted: boolean
}) {
  const [session, setSession] = useState(initial)
  const sessionRef = useRef(initial)
  setThumbKey(sessionRef.current.key)

  const writing = useRef(false)
  const localMutationSeqRef = useRef(0)

  const [page, setPage] = useState<Page>(readStartPage)
  const [start, setStart] = useState<StartPage>(readStartPage)

  const [theme, setTheme] = useState(() => {
    const t = localStorage.getItem("muninn.theme")
    // Graphite заменён тёплой тёмной темой 0.6.2
    if (t === "graphite") return "ember"
    return t && themes.includes(t) ? t : "ember"
  })

  const [minutes, setMinutes] = useState(() => {
    const value = Number(
      localStorage.getItem("muninn.lock") ?? 15
    )

    return [1, 5, 15, 30, 60].includes(value)
      ? value
      : 15
  })

  // Настройки редактора и базы знаний (0.4.0), локально на
  // устройстве: номера строк, размер шрифта, формат даты
  // дневника, видимость шаблонов в поиске и графе.
  const [editorNumbers, setEditorNumbers] = useState(
    () => localStorage.getItem("muninn.editorNumbers") === "1"
  )
  const [editorFont, setEditorFont] = useState(() => {
    const value = Number(
      localStorage.getItem("muninn.editorFont") ?? 15
    )
    return [13, 15, 17, 19].includes(value) ? value : 15
  })
  const [dailyFormat, setDailyFormat] = useState(() => {
    const value = localStorage.getItem("muninn.dailyFormat")
    return value && ["YYYY-MM-DD", "DD.MM.YYYY", "DD-MM-YYYY"]
      .includes(value)
      ? value
      : "YYYY-MM-DD"
  })
  const [showTemplates, setShowTemplates] = useState(
    () => localStorage.getItem("muninn.showTemplates") === "1"
  )
  const [templateMenu, setTemplateMenu] = useState(false)

  const [drawer, setDrawer] = useState(false)
  const [railMini, setRailMini] = useState(() => localStorage.getItem("muninn.railMini") === "1")
  useEffect(() => {
    localStorage.setItem("muninn.railMini", railMini ? "1" : "0")
  }, [railMini])
  useRailGestures(setRailMini, setDrawer)
  useListKeys()
  // Редактор догружается в простое, чтобы первая заметка открылась сразу.
  useEffect(() => {
    const timer = setTimeout(() => void loadEditor().catch(() => {}), 1500)
    return () => clearTimeout(timer)
  }, [])
  const [foldersOpen, setFoldersOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<
    "general" | "storage" | "sync" | "security"
  >("general")
  const [notesLayout, setNotesLayout] = useState<"split" | "grid">(() => {
    const v = localStorage.getItem("muninn.notesLayout")
    return v === "split" ? "split" : "grid"
  })
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true
  )

  useEffect(() => {
    localStorage.setItem("muninn.notesLayout", notesLayout)
  }, [notesLayout])

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const onChange = () => setIsDesktop(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query)
  const [folder, setFolder] = useState("")
  const [quick, setQuick] = useState("")
  const [editor, setEditor] = useState<Note | null>(null)
  // Вкладки открытых заметок (десктоп): id в localStorage, активная —
  // та, что в редакторе. После перезагрузки вкладки на месте, заметка
  // открывается кликом по вкладке.
  const [openTabIds, setOpenTabIds] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.openTabs") || "[]")
      return Array.isArray(raw)
        ? raw.filter(x => typeof x === "string").slice(-20)
        : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    localStorage.setItem("muninn.openTabs", JSON.stringify(openTabIds))
  }, [openTabIds])
  const editorRef = useRef<Note | null>(null)
  editorRef.current = editor
  const pageRef = useRef(page)
  pageRef.current = page
  const folderRef = useRef(folder)
  folderRef.current = folder
  // Позиция прокрутки списка по разделам: возврат из заметки — на то
  // же место, а не в начало.
  const [tabTitles, setTabTitles] = useState<Record<string, string>>({})
  const tabDrafts = useRef(new Map<string, Note>())
  const scrollPositions = useRef(new Map<string, number>())
  const scrollVisible = useRef(new Map<string, number>())
  const listScrollEl = useRef<HTMLElement | null>(null)
  function saveListScroll() {
    if (listScrollEl.current) {
      const key = scrollKey(pageRef.current, folderRef.current)
      scrollPositions.current.set(key, listScrollEl.current.scrollTop)
      scrollVisible.current.set(key, visibleCountRef.current)
    }
  }
  function restoreListScroll(page: string = pageRef.current, folder: string = folderRef.current) {
    const key = scrollKey(page, folder)
    const top = scrollPositions.current.get(key)
    if (top == null) return
    const count = scrollVisible.current.get(key)
    if (count) setVisibleCount(c => Math.max(c, count))
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (listScrollEl.current) listScrollEl.current.scrollTop = top
    }))
  }
  const visibleCountRef = useRef(120)
  const listScrollRef = useCallback((el: HTMLElement | null) => {
    listScrollEl.current = el
  }, [])
  const onListScroll = useCallback(() => {
    if (listScrollEl.current) {
      const key = scrollKey(pageRef.current, folderRef.current)
      scrollPositions.current.set(key, listScrollEl.current.scrollTop)
      scrollVisible.current.set(key, visibleCountRef.current)
    }
  }, [])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  // Пока открыт редактор, фон не трогает заметки: черновик затёр бы результат.
  useOcrIndex(session.vault, session.key, !!editor || busy,
    transform => change(transform))
  const [cloudStats, setCloudStats] = useState<CloudStorageStats | null>(null)
  const [gallery, setGallery] = useState<{
    images: ImageData[]
    index: number
  } | null>(null)
  const [cleanupMessage, setCleanupMessage] = useState("")
  const [dataTask, setDataTask] = useState("")
  const bulk = useNoteSelection()
  const [selectMode, setSelectMode] = useState(false)
  const [folderDialog, setFolderDialog] =
    useState<FolderDialogState | null>(null)
  const [toast, setToast] =
    useState<{ text: string; note?: Note; undo?: () => void } | null>(null)

  const [sortField, setSortField] = useState<SortField>(() => {
    const v = localStorage.getItem("muninn.sortField")
    return v === "created" || v === "updated" || v === "title"
      ? v
      : "created"
  })
  const [sortDir, setSortDir] = useState<SortDir>(() => {
    const v = localStorage.getItem("muninn.sortDir")
    return v === "asc" || v === "desc" ? v : "desc"
  })
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const v = localStorage.getItem("muninn.viewMode")
    return v === "grid" || v === "list" ? v : "grid"
  })
  const [taskFilter, setTaskFilter] = useState<
    "all" | "today" | "overdue" | "priority" | "done"
  >("all")
  const [tasksView, setTasksView] = useState<"list" | "kanban" | "calendar">(() => {
    const v = localStorage.getItem("muninn.tasksView")
    return v === "kanban" || v === "calendar" ? v : "list"
  })
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [inlineTaskDraft, setInlineTaskDraft] = useState<Record<string, string>>({})
  const [showDoneTasks, setShowDoneTasks] = useState(false)
  // Чек-листы импорта/шаблонов в задачах: по умолчанию скрыты.
  const [showImportChecklists, setShowImportChecklists] = useState(
    () => localStorage.getItem("muninn.showImportChecklists") === "1"
  )
  useEffect(() => {
    localStorage.setItem(
      "muninn.showImportChecklists", showImportChecklists ? "1" : "0")
  }, [showImportChecklists])
  const [visibleCount, setVisibleCount] = useState(120)
  visibleCountRef.current = visibleCount
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [colorFilter, setColorFilter] = useState<Note["color"] | "">("")
  const [onlyWithImages, setOnlyWithImages] = useState(false)
  const [onlyWithTasks, setOnlyWithTasks] = useState(false)
  const [onlyWithLinks, setOnlyWithLinks] = useState(false)
  const [onlyRecent7d, setOnlyRecent7d] = useState(false)
  const [onlyUntagged, setOnlyUntagged] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [quickExpanded, setQuickExpanded] = useState(false)
  const [colorMenuId, setColorMenuId] = useState<string | null>(null)
  const [pinnedSections, setPinnedSections] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.pinnedSections") || "[]")
      return Array.isArray(raw) ? raw.filter(x => typeof x === "string") : []
    } catch {
      return []
    }
  })
  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.recentNotes") || "[]")
      return Array.isArray(raw) ? raw.filter(x => typeof x === "string").slice(0, 12) : []
    } catch {
      return []
    }
  })
  const [navHistory, setNavHistory] = useState<{ ids: string[]; index: number }>({
    ids: [],
    index: -1
  })
  const activeFilterCount =
    (colorFilter ? 1 : 0) +
    (onlyWithImages ? 1 : 0) +
    (onlyWithTasks ? 1 : 0) +
    (onlyWithLinks ? 1 : 0) +
    (onlyRecent7d ? 1 : 0) +
    (onlyUntagged ? 1 : 0)

  useEffect(() => {
    localStorage.setItem("muninn.pinnedSections", JSON.stringify(pinnedSections))
  }, [pinnedSections])

  useEffect(() => {
    localStorage.setItem("muninn.recentNotes", JSON.stringify(recentIds))
  }, [recentIds])

  // Единая точка открытия редактора: вкладка на десктопе, запись в
  // истории браузера (Android «Назад» закрывает заметку, а не
  // приложение) и сохранение позиции списка.
  function openEditor(note: Note, pushHistory = true) {
    saveListScroll()
    tabDrafts.current.set(note.id, note)
    setEditor(note)
    if (isDesktop) {
      setOpenTabIds(prev => openTabLogic(prev, note.id))
    }
    if (pushHistory) {
      const state = history.state as { muninnNote?: string } | null
      if (state?.muninnNote !== note.id) {
        history.pushState({ muninnNote: note.id }, "", location.hash)
      }
    }
  }

  function closeEditor() {
    const current = editorRef.current
    if (isDesktop && current && openTabIds.includes(current.id)) {
      const next = closeTabLogic(openTabIds, current.id, current.id)
      setOpenTabIds(next.ids)
      const neighbor = next.activeId
        ? notesByIdRef.current.get(next.activeId)
          ?? tabDrafts.current.get(next.activeId)
        : null
      if (neighbor) {
        setEditor(neighbor)
        history.replaceState(
          { muninnNote: neighbor.id }, "", location.hash)
        return
      }
    }
    setEditor(null)
    // Текущую запись истории делаем обычной записью раздела: Back
    // после закрытия крестиком не откроет заметку снова.
    history.replaceState(null, "", location.hash)
    restoreListScroll()
  }

  function closeTabById(id: string) {
    const current = editorRef.current
    const next = closeTabLogic(openTabIds, current?.id ?? null, id)
    setOpenTabIds(next.ids)
    if (current?.id !== id) return
    const neighbor = next.activeId
      ? notesByIdRef.current.get(next.activeId)
        ?? tabDrafts.current.get(next.activeId)
      : null
    if (neighbor) {
      setEditor(neighbor)
      history.replaceState({ muninnNote: neighbor.id }, "", location.hash)
    } else {
      setEditor(null)
      history.replaceState(null, "", location.hash)
      restoreListScroll()
    }
  }

  function openNote(note: Note, recordHistory = true) {
    openEditor(note)
    setRecentIds(prev => [note.id, ...prev.filter(id => id !== note.id)].slice(0, 12))
    if (recordHistory) {
      setNavHistory(prev => {
        if (prev.ids[prev.index] === note.id) return prev
        const nextIds = [...prev.ids.slice(0, prev.index + 1), note.id].slice(-40)
        return { ids: nextIds, index: nextIds.length - 1 }
      })
    }
  }

  function goBack() {
    if (navHistory.index <= 0) return
    const nextIdx = navHistory.index - 1
    const target = notesById.get(navHistory.ids[nextIdx])
    if (!target) return
    setNavHistory(prev => ({ ...prev, index: nextIdx }))
    openNote(target, false)
  }

  function goForward() {
    if (navHistory.index < 0 || navHistory.index >= navHistory.ids.length - 1) return
    const nextIdx = navHistory.index + 1
    const target = notesById.get(navHistory.ids[nextIdx])
    if (!target) return
    setNavHistory(prev => ({ ...prev, index: nextIdx }))
    openNote(target, false)
  }

  function togglePinSection(path: string) {
    const key = path.toLowerCase()
    setPinnedSections(prev =>
      prev.some(p => p.toLowerCase() === key)
        ? prev.filter(p => p.toLowerCase() !== key)
        : [path, ...prev]
    )
  }

  function assignNoteToSection(noteId: string, sectionPath: string) {
    const target = notesById.get(noteId)
    if (!target) return
    const clean = sectionPath.replace(/^#+/, "").trim()
    if (!clean) return
    const nextTags = [...new Set([...target.tags, clean])].slice(0, 100)
    patch(target, { tags: nextTags })
    setToast({ text: `Добавлено в раздел «${clean}»`, note: target })
  }

  useEffect(() => {
    localStorage.setItem("muninn.tasksView", tasksView)
  }, [tasksView])

  useEffect(() => {
    localStorage.setItem("muninn.sortField", sortField)
  }, [sortField])
  useEffect(() => {
    localStorage.setItem("muninn.sortDir", sortDir)
  }, [sortDir])
  useEffect(() => {
    localStorage.setItem("muninn.viewMode", viewMode)
  }, [viewMode])

  useEffect(() => {
    setVisibleCount(120)
  }, [page, folder, deferredQuery, sortField, sortDir, colorFilter, onlyWithImages, onlyWithTasks])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 7000)
    return () => window.clearTimeout(timer)
  }, [toast])
  const [bulkTag, setBulkTag] = useState("")

  // Huginn Sync: честный статус, очередь и конфликты.
  const [syncInfo, setSyncInfo] = useState<SyncInfo>({
    kind: "synced",
    generation: initial.v2?.generation
  })
  const [conflict, setConflict] = useState<{
    result: MergeResult
    remote: RemoteState
    choices: ConflictChoices
  } | null>(null)
  const [showConflicts, setShowConflicts] = useState(false)
  const [remoteDeviceName, setRemoteDeviceName] = useState("")
  const [pendingOffer, setPendingOffer] = useState(0)
  const deviceRef = useRef(deviceIdentity())
  const pendingRef = useRef(false)
  const awaitingOfferRef = useRef(false)
  const conflictRef = useRef<typeof conflict>(null)
  conflictRef.current = conflict

  const searchRef = useRef<HTMLInputElement>(null)
  const shareHandled = useRef(false)

  useEffect(() => {
    if (shareHandled.current) return
    shareHandled.current = true

    const params = new URLSearchParams(location.search)
    const parts = [
      params.get("title"),
      params.get("text"),
      params.get("url")
    ].filter((v): v is string => Boolean(v?.trim()))

    if (!parts.length) return

    history.replaceState(null, "", location.pathname)
    setQuick([...new Set(parts)].join("\n"))
    setPage("home")
  }, [])

  const vault = session.vault
  useEffect(() => warmSearch(vault.notes), [vault.notes])

  const active = useMemo(
    () => vault.notes.filter(n => !n.archived && !n.deleted),
    [vault.notes]
  )

  const notesById = useMemo(
    () => new Map(vault.notes.map(n => [n.id, n])),
    [vault.notes]
  )
  const notesByIdRef = useRef(notesById)
  notesByIdRef.current = notesById

  // Вкладки навсегда удалённых заметок закрываются сами; открытая
  // новая (ещё не сохранённая) заметка вкладку не теряет.
  useEffect(() => {
    setOpenTabIds(prev => {
      const next = pruneTabs(
        prev, new Set(notesById.keys()), editorRef.current?.id)
      return next.length === prev.length ? prev : next
    })
  }, [notesById])

  // Android «Назад»: запись истории заметки ушла — закрываем редактор
  // и возвращаемся в список на то же место. Вперёд — открываем снова.
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const noteId = (e.state as { muninnNote?: string } | null)?.muninnNote
      const current = editorRef.current
      if (noteId && current?.id !== noteId) {
        const target = notesByIdRef.current.get(noteId)
        if (target) {
          saveListScroll()
          setEditor(target)
          return
        }
      }
      if (!noteId && current) {
        setEditor(null)
        restoreListScroll()
      }
    }
    addEventListener("popstate", onPop)
    return () => removeEventListener("popstate", onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const folders = useMemo(
    () => allFolderPaths({ notes: active, folders: vault.folders }),
    [active, vault.folders]
  )

  const folderTree = useMemo(
    () => buildFullTree({ notes: active, folders: vault.folders }),
    [active, vault.folders]
  )

  const { sections: sectionList, inboxCount } = useMemo(
    () => buildSectionList(active, vault.folders, pinnedSections),
    [active, vault.folders, pinnedSections]
  )

  const tagStats = useMemo(
    () => collectTagStatistics(active),
    [active]
  )

  const allTagNames = useMemo(
    () => tagStats.map(t => t.name),
    [tagStats]
  )

  const pinnedCount = useMemo(
    () => active.reduce((acc, n) => acc + (n.pinned ? 1 : 0), 0),
    [active]
  )

  const tasks = useMemo(() => {
    // Сортируем заметки по дате создания (сначала новые), сохраняя
    // точный порядок строк внутри каждого чеклиста (например, из Keep).
    const ordered = sortNotes(
      notesForTasks(active, showImportChecklists), {
        field: "created",
        dir: "desc",
        pinnedFirst: true
      })
    return ordered.flatMap(tasksFromNote)
  }, [active, showImportChecklists])

  const openTasks = useMemo(
    () => tasks.filter(t => !t.done),
    [tasks]
  )

  const doneTasks = useMemo(
    () => tasks.filter(t => t.done),
    [tasks]
  )

  const todayStr = formatDate(new Date())

  const taskGroups = useMemo(
    () => groupTasks(tasks, todayStr),
    [tasks, todayStr]
  )

  useEffect(() => {
    const urgent = taskGroups.overdue.length + taskGroups.today.length
    document.title = urgent > 0 ? `(${urgent}) Muninn` : "Muninn"
    return () => {
      document.title = "Muninn"
    }
  }, [taskGroups.overdue.length, taskGroups.today.length])

  const importFolderCount = useMemo(
    () =>
      active.filter(n => (n.folder || "").startsWith("Импорт/")).length,
    [active]
  )

  const emptyNoteCount = useMemo(
    () =>
      active.filter(
        n =>
          !n.title.trim() &&
          !n.body.trim() &&
          n.images.length === 0 &&
          (n.files?.length ?? 0) === 0
      ).length,
    [active]
  )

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem("muninn.theme", theme)
  }, [theme])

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

      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteOpen, navHistory, notesById])

  // Ctrl+V и перетаскивание картинок в любом месте страницы, пока не
  // открыта заметка (там их принимает редактор): создаётся новая
  // заметка с картинкой, без предварительного клика.
  const dropRef = useRef<(files: File[]) => boolean>(() => false)
  dropRef.current = files => {
    // Открыта заметка: картинку примет её редактор.
    if (editor || !files.length) return false
    if (!busy) run(addQuickImages(files))
    return true
  }
  useEffect(
    () => installImagePaste(files => dropRef.current(files)),
    []
  )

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
  }, [minutes, lock, trusted])

  useEffect(() => {
    const block = (e: BeforeUnloadEvent) => {
      if (editor || writing.current) {
        e.preventDefault()
        e.returnValue = ""
      }
    }

    window.addEventListener("beforeunload", block)

    return () => window.removeEventListener(
      "beforeunload",
      block
    )
  }, [editor])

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

  // --- Huginn Sync -------------------------------------------------
  // session.vault — текущее локальное состояние, session.v2 — база
  // последней успешной синхронизации. Локальные изменения при 409 и
  // сетевой ошибке не откатываются: 409 уходит в слияние, сеть — в
  // зашифрованную офлайн-очередь.

  function setLocalSession(next: Session) {
    sessionRef.current = next
    setSession(next)
  }

  async function countChanged(
    base: Session["v2"],
    localVault: Vault
  ): Promise<number> {
    if (!base) return localVault.notes.length

    let changed = 0
    const localIds = new Set(localVault.notes.map(n => n.id))

    let seen = 0
    for (const note of localVault.notes) {
      const before = base.noteObjects[note.id]
      if (!before || before.hash !== await notePayloadHash(note)) {
        changed++
      }
      // Уступаем главный поток отрисовке: цепочка микрозадач на
      // 1 769 заметок не давала браузеру нарисовать оптимистичное
      // обновление (карточка «висела» после удаления).
      if (++seen % 128 === 0)
        await new Promise(r => setTimeout(r, 0))
    }

    for (const id of Object.keys(base.noteObjects)) {
      if (!localIds.has(id)) changed++
    }

    return changed
  }

  const outboxRef = useRef<Promise<void>>(Promise.resolve())
  // Фид виджета Pogodel: публикуем после успешной синхронизации,
  // только если хэш задач изменился (или принудительно при
  // подключении/перевыпуске, когда сменился ключ).
  const widgetFeedHashRef = useRef("")
  const widgetPublishingRef = useRef(false)
  const widgetPublishPendingRef = useRef<{
    vault: Vault
    generation: number
    force: boolean
  } | null>(null)

  async function connectWidget() {
    const { widgetKey, raw } = await generateWidgetKey(sessionRef.current.key)
    const { token } = await issueWidgetToken()
    await change(v => ({ ...v, widgetKey }))
    const config = JSON.stringify({ url: location.origin, token, key: base64(raw) })
    try {
      await navigator.clipboard.writeText(config)
      setToast({ text: "Строка подключения скопирована" })
    } catch {
      prompt("Скопируйте строку подключения:", config)
    }
  }

  async function disableWidget() {
    await revokeWidgetToken()
    await change(v => ({ ...v, widgetKey: undefined }))
  }

  async function publishWidgetFeed(
    vaultSnapshot: Vault,
    generation: number,
    force = false
  ): Promise<void> {
    if (!vaultSnapshot.widgetKey) return
    if (widgetPublishingRef.current) {
      // Правка во время отправки фида не теряется: после текущей
      // публикации уйдёт самая свежая версия.
      widgetPublishPendingRef.current = {
        vault: vaultSnapshot, generation, force
      }
      return
    }
    widgetPublishingRef.current = true
    try {
      let current: { vault: Vault; generation: number; force: boolean } |
        null = { vault: vaultSnapshot, generation, force }
      while (current) {
        const widgetKey = current.vault.widgetKey
        if (widgetKey) {
          const feed = buildWidgetFeed(current.vault.notes, Date.now())
          const hash = await widgetFeedHash(feed)
          if (current.force || hash !== widgetFeedHashRef.current) {
            const raw = await unwrapWidgetKey(
              sessionRef.current.key, widgetKey)
            try {
              const payload = await encryptWidgetFeed(raw, feed)
              await putWidgetFeed({
                v: 1,
                generation: current.generation,
                updatedAt: feed.generatedAt,
                payload
              })
            } finally {
              raw.fill(0)
            }
            widgetFeedHashRef.current = hash
          }
        }
        current = widgetPublishPendingRef.current
        widgetPublishPendingRef.current = null
      }
    } catch {
      // Фид догонит при следующей синхронизации: хэш не
      // запоминаем, индикатор синхронизации не трогаем.
      widgetPublishPendingRef.current = null
    } finally {
      widgetPublishingRef.current = false
    }
  }
  const openEditorRef = useRef(false)
  openEditorRef.current = Boolean(editor)

  // Подтянуть чужие правки. Только когда нечего терять: нет
  // неотправленного, конфликта и открытого редактора.
  async function pullRemote() {
    const busyNow = () => writing.current || pendingRef.current ||
      Boolean(conflictRef.current) || openEditorRef.current
    if (busyNow() || backgroundPaused()) return
    const seq = localMutationSeqRef.current
    const head = await getHead2()
    const cur = sessionRef.current
    if (busyNow() || !head.exists || !head.generation ||
        head.generation <= (cur.v2?.generation ?? 0)) return
    const remote = await loadRemoteState(cur.key)
    if (busyNow() || seq !== localMutationSeqRef.current) return
    const next: Session = {
      ...cur,
      vault: remote.vault,
      v2: remote.state,
      envelope: { ...cur.envelope, revision: remote.generation }
    }
    setLocalSession(next)
    setSyncInfo({
      kind: "synced", generation: remote.generation, at: Date.now()
    })
    if (trusted) {
      void saveFastSnapshot(next.key, {
        header: next.envelope, vault: next.vault,
        v2: remote.state, savedAt: Date.now()
      })
    }
    void publishWidgetFeed(next.vault, remote.generation)
  }

  useEffect(() => {
    const pull = () => {
      if (document.visibilityState === "visible") {
        void pullRemote().catch(() => {})
      }
    }
    window.addEventListener("online", pull)
    document.addEventListener("visibilitychange", pull)
    const timer = window.setInterval(pull, 30000)
    return () => {
      window.removeEventListener("online", pull)
      document.removeEventListener("visibilitychange", pull)
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function queueSnapshot(localVault: Vault) {
    const current = sessionRef.current
    if (!current.v2) return

    const changed = await countChanged(current.v2, localVault)
    await savePending(current.key, {
      vault: localVault,
      base: current.v2,
      changed,
      savedAt: Date.now()
    })
    pendingRef.current = true
    return changed
  }

  function registerThisDevice() {
    if (!shouldRegisterDevice()) return
    const device = deviceRef.current
    registerDevice(device.id, device.name)
      .then(() => markDeviceRegistered())
      .catch(() => {})
  }

  async function syncSucceeded(next: Session, seqAtStart?: number) {
    // Если пока шла долгая загрузка в облако, пользователь успел
    // переключить ещё задачи или добавить новую — НЕ откатываем
    // локальный vault назад, обновляем только метаданные v2/ревизию.
    const hasNewerLocal =
      seqAtStart !== undefined && localMutationSeqRef.current !== seqAtStart
    const mergedSession: Session = hasNewerLocal
      ? {
          ...next,
          vault: sessionRef.current.vault
        }
      : next
    setLocalSession(mergedSession)
    pendingRef.current = false
    awaitingOfferRef.current = false
    setPendingOffer(0)
    setConflict(null)
    setShowConflicts(false)
    setSyncInfo({
      kind: "synced",
      generation: next.v2?.generation,
      at: Date.now()
    })
    // Если есть более новая неотправленная правка, копию не стираем.
    // Но её снимок записан со старой базой: после перезапуска наша же
    // публикация выглядела бы чужой правкой. Переписываем с новой.
    if (hasNewerLocal) {
      await (outboxRef.current = outboxRef.current
        .then(() => queueSnapshot(sessionRef.current.vault))
        .then(() => {}, () => {}))
    } else {
      await (outboxRef.current = outboxRef.current
        .then(() => clearPending(mergedSession.vault.id))
        .catch(() => {}))
    }
    if (trusted && next.v2) {
      void saveFastSnapshot(mergedSession.key, {
        header: mergedSession.envelope,
        vault: mergedSession.vault,
        v2: next.v2,
        savedAt: Date.now()
      })
    }
    registerThisDevice()
    void publishWidgetFeed(next.vault, next.v2?.generation ?? 0)
  }

  // Манифесты, отправленные этой вкладкой. Не localStorage: соседняя
  // вкладка приняла бы чужую публикацию за свою и затёрла правку.
  const sentManifestsRef = useRef(new Set<string>())

  // Одна попытка синхронизации локального состояния. Повторный 409
  // во время слияния обрабатывается новым витком слияния, выборы
  // владельца сохраняются по подписи пары версий.
  async function attemptSync(
    localVault: Vault,
    choices: ConflictChoices = {},
    seqAtStart: number = localMutationSeqRef.current
  ): Promise<void> {
    let vaultToSave = localVault
    let base = sessionRef.current

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const next = await persistV2(
          { ...base, vault: vaultToSave },
          vaultToSave,
          deviceRef.current.id,
          (expected, manifestId, generation) => {
            sentManifestsRef.current.add(manifestId)
            return publishHead(expected, manifestId, generation)
          }
        )
        await syncSucceeded(next, seqAtStart)
        return
      } catch (error) {
        const status = error instanceof CloudError
          ? error.status
          : 0

        if (status === 409) {
          const remote = await loadRemoteState(base.key)

          // Облако держит нашу же публикацию, ответ на которую не
          // дошёл: это новая база, а не чужая правка.
          if (sentManifestsRef.current.has(remote.manifestId)) {
            vaultToSave = sessionRef.current.vault
            base = {
              ...base,
              vault: vaultToSave,
              v2: remote.state,
              envelope: { ...base.envelope, revision: remote.generation }
            }
            setLocalSession(base)
            continue
          }

          // Берём самое свежее локальное состояние: правки могли
          // появиться, пока шла загрузка.
          let result: MergeResult
          do {
            vaultToSave = sessionRef.current.vault
            result = await reconcile(
              base.key, base.v2, vaultToSave.notes, remote)
          } while (vaultToSave !== sessionRef.current.vault)

          if (!result.conflicts.length) {
            // Независимые правки: молчаливое слияние поверх
            // удалённой generation.
            vaultToSave = {
              ...vaultToSave,
              notes: result.merged,
              folders: mergeFolderMeta(
                vaultToSave.folders, remote.vault.folders),
              searches: [...new Set([
                ...(vaultToSave.searches ?? []),
                ...(remote.vault.searches ?? [])
              ])].slice(0, 30)
            }
            base = {
              ...base,
              vault: vaultToSave,
              v2: remote.state,
              envelope: {
                ...base.envelope,
                revision: remote.generation
              }
            }
            setLocalSession(base)
            continue
          }

          const keptChoices: ConflictChoices = {}
          for (const item of result.conflicts) {
            if (choices[item.signature]) {
              keptChoices[item.signature] = choices[item.signature]
            }
          }

          // Диагностика без содержимого: какими полями версии
          // реально различаются (имена полей и счётчики).
          const fieldCounts = new Map<string, number>()
          for (const item of result.conflicts.slice(0, 200)) {
            for (const field of noteDiffFields(item.local, item.remote)) {
              fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1)
            }
          }
          logDiag("info",
            "Конфликты синхронизации: " + result.conflicts.length +
            "; различающиеся поля: " +
            [...fieldCounts].map(([f, n]) => f + "=" + n).join(", "))

          setLocalSession({ ...base, vault: sessionRef.current.vault })
          setConflict({ result, remote, choices: keptChoices })
          setShowConflicts(true)
          setSyncInfo({ kind: "conflict" })
          await queueSnapshot(sessionRef.current.vault).catch(() => {})

          if (remote.deviceId) {
            listDevices()
              .then(devices => setRemoteDeviceName(
                devices.find(d => d.id === remote.deviceId)?.name ?? ""
              ))
              .catch(() => {})
          }
          return
        }

        if (status === 401) {
          // Честная ошибка доступа. Снимок всё равно кладём в
          // очередь: локальные правки не должны пропасть при
          // перезапуске, пока владелец чинит серверный ключ.
          setLocalSession({ ...base, vault: sessionRef.current.vault })
          await queueSnapshot(sessionRef.current.vault).catch(() => {})
          setSyncInfo({ kind: "error" })
          throw error
        }

        if (error instanceof Error && error.name === "ZodError") {
          setError("Данные не прошли проверку и не отправлены. " +
            "Проверьте последнюю изменённую заметку.")
        }

        // Сеть или серверная ошибка: офлайн-очередь.
        setLocalSession({ ...base, vault: sessionRef.current.vault })
        const changed = await queueSnapshot(sessionRef.current.vault)
          .catch(() => undefined)
        setSyncInfo({
          kind: navigator.onLine ? "pending" : "offline",
          changed
        })
        return
      }
    }

    // Слишком много повторных конфликтов подряд: локальное
    // состояние сохранено в очередь, владелец решит вручную.
    setLocalSession({ ...base, vault: sessionRef.current.vault })
    const changed = await queueSnapshot(sessionRef.current.vault).catch(() => undefined)
    setSyncInfo({ kind: "pending", changed })
  }

  const [enqueue] = useState(() => createWriteQueue(active => {
    writing.current = active
    setBusy(active)
  }))

  function withWriting<T>(action: () => Promise<T>): Promise<T> {
    return enqueue(async () => {
      setError("")
      return action()
    })
  }

  async function change(
    transform: (v: Vault) => Vault
  ) {
    // 0 мс оптимистичное обновление UI: чекбоксы, закрепление, цвета и
    // перетаскивание реагируют мгновенно в тот же кадр, а облако
    // догоняет в фоне последовательной очередью.
    const before = sessionRef.current
    const transformed = transform(before.vault)

    const previousBodies = new Map(
      before.vault.notes.map(n => [n.id, n.body])
    )
    const nextVault: Vault = {
      ...transformed,
      notes: transformed.notes.map(note =>
        previousBodies.get(note.id) === note.body
          ? note
          : { ...note, body: markTasks(note.body) }
      )
    }

    const mySeq = ++localMutationSeqRef.current
    awaitingOfferRef.current = false
    setPendingOffer(0)
    setLocalSession({ ...before, vault: nextVault })

    // Сначала копия на устройстве, потом сеть: закрытая вкладка
    // или обрыв не должны уносить правку с собой.
    const stored = outboxRef.current = outboxRef.current
      .then(() => queueSnapshot(nextVault))
      .then(() => {}, () => {})

    await withWriting(async () => {
      await stored
      // Если уже есть более свежая локальная мутация — её синхронизирует
      // последний элемент очереди, не тратим лишний PUT.
      if (localMutationSeqRef.current !== mySeq) return
      await attemptSync(
        sessionRef.current.vault,
        conflictRef.current?.choices,
        mySeq
      )
    })
  }

  async function applyConflicts() {
    const current = conflictRef.current
    if (!current) return

    await withWriting(async () => {
      const date = new Date().toLocaleDateString("ru-RU")
      const notes = resolveConflicts(
        current.result,
        current.choices,
        date
      )
      const resolved: Vault = {
        ...sessionRef.current.vault,
        notes
      }

      // База для публикации — удалённое состояние, поверх которого
      // владелец принял решение.
      setLocalSession({
        ...sessionRef.current,
        vault: resolved,
        v2: current.remote.state,
        envelope: {
          ...sessionRef.current.envelope,
          revision: current.remote.generation
        }
      })
      await attemptSync(resolved, current.choices)
    })
  }

  async function retryPending() {
    if (writing.current || conflictRef.current) return
    if (!pendingRef.current) return

    await withWriting(async () => {
      awaitingOfferRef.current = false
      setPendingOffer(0)
      await attemptSync(sessionRef.current.vault)
    }).catch(error => {
      setError(
        error instanceof Error
          ? error.message
          : "Не удалось отправить изменения."
      )
    })
  }

  // Восстановление офлайн-очереди после перезапуска: снимок
  // расшифровывается ключом уже разблокированного хранилища и
  // предлагается к отправке, а не уходит молча.
  useEffect(() => {
    let cancelled = false

    loadPending(initial.key, initial.vault.id)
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

  const inboxPullingRef = useRef(false)

  // Забор очереди внешнего API (/api/v1/inbox): записи расшифровывать
  // не нужно — мы шифруем их локально в хранилище v2 и сразу удаляем
  // из серверной очереди.
  async function pullInbox(): Promise<number> {
    if (inboxPullingRef.current || writing.current || conflictRef.current) {
      return 0
    }
    inboxPullingRef.current = true
    try {
      const items = await fetchInbox()
      if (!items.length) return 0

      const addedNotes: Note[] = []
      // Команды расширения и виджета расшифровываются отдельно от вырезок.
      const commands: Awaited<ReturnType<typeof decryptWidgetCommand>>[] = []
      const handled: string[] = []
      const widgetKey = sessionRef.current.vault.widgetKey
      // Ключ от прежней смены ключа хранилища не должен стопорить входящие.
      const raw = widgetKey
        ? await unwrapWidgetKey(sessionRef.current.key, widgetKey).catch(() => null)
        : null
      for (const item of items.filter(i => i.body.startsWith(WIDGET_PREFIX))) {
        if (!raw) continue
        try {
          commands.push(await decryptWidgetCommand(raw, item.body))
          handled.push(item.id)
        } catch {
          // чужой ключ: оставляем в ящике, мусорную заметку не создаём
        }
      }
      const folderPaths = allFolderPaths({
        notes: sessionRef.current.vault.notes,
        folders: sessionRef.current.vault.folders
      })

      for (const item of items.filter(i => !i.body.startsWith(WIDGET_PREFIX))) {
        handled.push(item.id)
        let title = item.title
        let body = item.body
        let itemFolder = item.folder
        let tags = item.tags
        let mode = item.mode

        if (
          body.startsWith(SEALED_PREFIX) &&
          sessionRef.current.vault.inboxKey
        ) {
          try {
            const opened = await unsealInboxPayload(
              sessionRef.current.key,
              sessionRef.current.vault.inboxKey,
              body
            )
            title = opened.title ?? title
            body = opened.body
            itemFolder = opened.folder ?? itemFolder
            tags = opened.tags ?? tags
            mode = opened.kind ?? mode
          } catch {
            // Если конверт не расшифровался — оставим как есть с пометкой, не теряя запись
          }
        }

        const raw = body || title
        const capture = buildCapture(
          mode,
          raw,
          new Date(item.createdAt || Date.now()),
          folderPaths
        )
        const n = newNote(capture?.body ?? body)
        n.title = title || capture?.title || ""
        n.folder = itemFolder || capture?.folder || "Входящие"
        n.tags = [...new Set([...tags])]
        if (item.createdAt > 0) {
          n.created = item.createdAt
          n.updated = item.createdAt
        }
        addedNotes.push(n)
      }

      if (!handled.length) return 0
      addedNotes.reverse()
      await change(v => commands.reduce(
        (next, command) => applyWidgetCommand(
          next, command, new Date().toLocaleDateString("sv"), folderPaths).vault,
        { ...v, notes: [...addedNotes, ...v.notes] }))
      await ackInbox(handled).catch(() => {})
      if (!addedNotes.length) return commands.length

      setToast({
        text:
          addedNotes.length === 1
            ? "Получена запись через API"
            : `Получено записей через API: ${addedNotes.length}`,
        note: addedNotes[0]
      })
      return addedNotes.length
    } finally {
      inboxPullingRef.current = false
    }
  }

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

  function run(action: Promise<void>) {
    action.catch(e => {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось сохранить данные."
      )
    })
  }

  // Операция над папками: сначала пробный прогон на текущем
  // хранилище (понятная ошибка прямо в диалоге), затем одно
  // атомарное сохранение.
  function folderOp(op: (v: Vault) => Vault) {
    op(sessionRef.current.vault)
    run(change(op))
  }

  // Выбранная папка переехала вместе с содержимым.
  function followFolder(from: string, to: string) {
    if (folder === from || folder.startsWith(from + "/")) {
      setFolder(to + folder.slice(from.length))
    }
  }

  async function put(n: Note) {
    await change(v => ({
      ...v,
      notes: v.notes.some(x => x.id === n.id)
        ? v.notes.map(x => x.id === n.id ? n : x)
        : [n, ...v.notes]
    }))
  }

  // Версия заметки, которую видел открытый редактор.
  const editorBaseRef = useRef<Note | null>(null)
  if (editorBaseRef.current?.id !== editor?.id) {
    editorBaseRef.current = editor
  }

  function applyDraft(notes: Note[], draft: Note): Note[] {
    const base = editorBaseRef.current
    const { note, copy } = rebaseDraft(
      base?.id === draft.id ? base : undefined,
      draft,
      notes.find(x => x.id === draft.id),
      new Date().toLocaleDateString("ru-RU"))
    const next = notes.some(x => x.id === note.id)
      ? notes.map(x => x.id === note.id ? note : x)
      : [note, ...notes]
    return copy ? [copy, ...next] : next
  }

  async function putNow(n: Note) {
    run(change(v => {
      const notes = applyDraft(v.notes, n)
      if (editorBaseRef.current?.id === n.id) editorBaseRef.current = n
      return { ...v, notes }
    }))
  }

  // Переименование заметки вместе с обновлением [[ссылок]] в
  // других заметках — одним change(), чтобы синхронизация
  // Huginn видела одно атомарное изменение.
  async function renameNow(n: Note, renamed: { id: string; body: string }[]) {
    run(saveWithRename(n, renamed))
  }

  function moveToFolder(ids: string[], target: string) {
    // Тянем выбранную заметку: переезжает всё выделение.
    const all = new Set(ids.some(id => bulk.selected.has(id)) ? [...bulk.selected] : ids)
    run(change(v => ({
      ...v,
      notes: v.notes.map(n => all.has(n.id)
        ? { ...n, folder: target, updated: Date.now() } : n)
    })))
    setToast({ text: `Перемещено в «${target}»: ${all.size}` })
  }

  function dropFolder(path: string, parent: string) {
    const target = parent + "/" + path.split("/").pop()!
    try {
      folderOp(v => moveFolderInto(v, path, parent))
      followFolder(path, target)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось переместить папку.")
    }
  }

  async function saveWithRename(
    n: Note,
    renamed: { id: string; body: string }[]
  ) {
    const bodies = new Map(renamed.map(item => [item.id, item.body]))
    const saved = change(v => ({
      ...v,
      notes: applyDraft(v.notes, n).map(x => {
        const body = bodies.get(x.id)
        return body === undefined
          ? x
          : { ...x, body, updated: Date.now() }
      })
    }))
    if (editorBaseRef.current?.id === n.id) editorBaseRef.current = n
    await saved
  }

  function patch(n: Note, update: Partial<Note>) {
    const contentChanged =
      "title" in update ||
      "body" in update ||
      "images" in update
    run(put({
      ...n,
      ...update,
      updated: contentChanged ? Date.now() : n.updated
    }))
  }

  // Массовые действия: одна операция сохранения на все выбранные
  // заметки, а не отдельная загрузка на каждую (план 0.1.5, §15).
  function bulkApply(update: (n: Note) => Partial<Note>) {
    if (!bulk.count || busy) return
    const ids = bulk.selected
    run((async () => {
      await change(v => ({
        ...v,
        notes: updateSelectedNotes(v.notes, ids, n => ({
          ...n,
          ...update(n),
          updated: Date.now()
        }))
      }))
      bulk.clear()
      setSelectMode(false)
      setBulkTag("")
    })())
  }

  function bulkDeleteForever() {
    if (!bulk.count || busy) return
    if (!confirm(
      `Удалить безвозвратно выбранные заметки (${bulk.count})?`
    )) return
    const ids = bulk.selected
    run((async () => {
      await change(v => ({
        ...v,
        notes: v.notes.filter(n => !ids.has(n.id))
      }))
      bulk.clear()
      setSelectMode(false)
    })())
  }

  function bulkAddTag() {
    const tag = normalizeTag(bulkTag)
    if (!isValidTag(tag)) {
      setError("Недопустимый тег. Пример: работа/проекты")
      return
    }
    bulkApply(n => ({
      tags: [...new Set([...n.tags, tag])].slice(0, 100)
    }))
  }

  function toggleTask(noteId: string, taskId: string) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: toggleTaskBody(n, taskId, todayStr),
                updated: Date.now()
              }
            : n
        )
      }))
    )
  }

  function editTask(noteId: string, taskId: string, update: TaskPatch) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: updateTaskBody(n, taskId, update),
                updated: Date.now()
              }
            : n
        )
      }))
    )
    setEditingTaskId(null)
  }

  function removeTask(noteId: string, taskId: string) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: deleteTaskBody(n, taskId),
                updated: Date.now()
              }
            : n
        )
      }))
    )
  }

  function addTaskToNote(noteId: string, rawText: string) {
    const clean = rawText.trim()
    if (!clean) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: appendTaskToBody(n.body, clean),
                updated: Date.now()
              }
            : n
        )
      }))
    )
    setInlineTaskDraft(prev => ({ ...prev, [noteId]: "" }))
  }

  function rescheduleAllOverdue() {
    let totalMoved = 0
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n => {
          if (n.deleted || n.archived) return n
          const res = rescheduleOverdueInNote(n, todayStr)
          if (!res.moved) return n
          totalMoved += res.moved
          return { ...n, body: res.body, updated: Date.now() }
        })
      }))
    )
    setToast({
      text: `Просроченные задачи перенесены на сегодня (${totalMoved || taskGroups.overdue.length})`
    })
  }

  function cleanImportFolders() {
    if (!importFolderCount) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          !n.deleted && !n.archived && (n.folder || "").startsWith("Импорт/")
            ? { ...n, folder: "Входящие" }
            : n
        ),
        folders: v.folders.filter(
          f => f.path !== "Импорт" && !f.path.startsWith("Импорт/")
        )
      }))
    )
    setToast({ text: `Очищена папка «Импорт/…» (${importFolderCount})` })
  }

  function trashEmptyNotes() {
    if (!emptyNoteCount) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          !n.deleted &&
          !n.archived &&
          !n.title.trim() &&
          !n.body.trim() &&
          n.images.length === 0 &&
          (n.files?.length ?? 0) === 0
            ? { ...n, deleted: true }
            : n
        )
      }))
    )
    setToast({ text: `Пустые заметки отправлены в корзину (${emptyNoteCount})` })
  }

  function performRekey(
    currentPass: string,
    nextPass: string,
    rotateRecovery: boolean,
    fullKeyRotation = false
  ): Promise<string | undefined> {
    return withWriting(() => rekey(
      currentPass, nextPass, rotateRecovery, fullKeyRotation))
  }

  async function rekey(
    currentPass: string,
    nextPass: string,
    rotateRecovery: boolean,
    fullKeyRotation = false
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
      await updateHeaderV2(nextEnvelope)
      setLocalSession({ ...current, envelope: nextEnvelope })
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
    const persisted = await persistV2(
      {
        ...rotated,
        v2: {
          manifestId: current.v2?.manifestId ?? null,
          generation: current.v2?.generation ?? 0,
          noteObjects: {},
          attachments: {},
          history: await reencryptHistory(current, rotated.key)
        }
      },
      strippedVault,
      deviceRef.current.id,
      // Заголовок и манифест переключаются одной операцией.
      (expected, manifestId, generation) =>
        publishRekey(expected, manifestId, generation, rotated.envelope)
    )
    setLocalSession(persisted)
    await clearFastSnapshot()
    if (trusted) {
      await rememberDevice(persisted)
      if (persisted.v2) {
        void saveFastSnapshot(persisted.key, {
          header: persisted.envelope,
          vault: persisted.vault,
          v2: persisted.v2,
          savedAt: Date.now()
        })
      }
    }
    return recovery
  }

  async function enableSealedInbox(): Promise<string> {
    const pair = await generateInboxKeyPair(sessionRef.current.key)
    await change(v => ({ ...v, inboxKey: pair }))
    return pair.publicPem
  }

  function deleteForever(id: string) {
    run(change(v => ({
      ...v,
      notes: v.notes.filter(item => item.id !== id)
    })))
    if (editor?.id === id) closeEditor()
  }

  const activeFolder =
    folder && folder !== "__inbox__" ? folder : "Входящие"

  async function addQuick(mode: "note" | "task" | "checklist" = "note") {
    if (!quick.trim()) return

    // Срок, приоритет и @папка разбираются прямо из текста:
    // «Купить молоко завтра @Дом !!».
    const capture = buildCapture(
      mode,
      quick,
      new Date(),
      allFolderPaths({ notes: vault.notes, folders: vault.folders })
    )
    if (!capture) return

    const n = newNote(capture.body)
    n.title = capture.title
    n.folder = capture.folder || activeFolder

    setQuick("")
    await put(n)
  }

  async function addQuickImages(files: FileList | File[]) {
    const images: ImageData[] = []
    for (const file of [...files].slice(0, 10)) {
      try {
        const img = await processImage(file, {
          quality: "balanced",
          maxOutputBytes: 2 * 1024 * 1024
        })
        const image: ImageData = {
          id: crypto.randomUUID(),
          type: img.mime,
          name: file.name.slice(0, 255),
          data: base64(new Uint8Array(await img.blob.arrayBuffer())),
          size: img.storedBytes
        }
        const thumb = await createThumbnailSafe(image)
        if (thumb) {
          image.thumb = thumb
          image.thumbType = "image/webp"
        }
        images.push(image)
      } catch {
        setError("Не удалось обработать изображение. Допустимы JPG, PNG, WebP.")
      }
    }
    if (!images.length) return

    // Текст из поля быстрого ввода + картинки на своих местах.
    const text = quick.trim()
    const capture = text
      ? buildCapture(
          "note", text, new Date(),
          allFolderPaths({ notes: vault.notes, folders: vault.folders }))
      : null
    const n = newNote([
      capture?.body ?? "",
      images.map(imageMarkdown).join("\n\n")
    ].filter(Boolean).join("\n\n"))
    n.folder = capture?.folder || folder || "Входящие"
    n.images = images
    await put(n)
    setQuick("")
    setToast({
      text: images.length > 1
        ? `Сохранено картинок: ${images.length}`
        : "Картинка сохранена в новую заметку",
      note: n
    })
  }

  // Картинка из буфера обмена кнопкой: на телефоне Ctrl+V нет.
  async function pasteFromClipboard() {
    try {
      const files: File[] = []
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find(t => t.startsWith("image/"))
        if (type) {
          const blob = await item.getType(type)
          files.push(new File([blob], "буфер." + type.split("/")[1], { type }))
        }
      }
      if (!files.length) {
        setError("В буфере обмена нет картинки.")
        return
      }
      await addQuickImages(files)
    } catch {
      setError("Нет доступа к буферу обмена. Разрешите его в браузере.")
    }
  }

  function create() {
    setDrawer(false)
    setTemplateMenu(false)

    const n = newNote()
    n.folder = folder || "Входящие"

    openEditor(n)
  }

  // Daily Notes: заметка дня в папке «Дневник». Существующая
  // открывается, новая создаётся из шаблона «Дневник», если он
  // есть в папке «Шаблоны».
  function openDaily() {
    setDrawer(false)
    setTemplateMenu(false)
    const today = new Date()
    const existing = findDaily(vault.notes, today, dailyFormat)
    if (existing) {
      openEditor(existing)
      return
    }
    const title = dailyName(today, dailyFormat)
    const template = dailyTemplate(vault.notes)
    const n = newNote(
      template
        ? fillTemplate(template.body, title, today, dailyFormat)
        : ""
    )
    n.title = title
    n.folder = DAILY_FOLDER
    if (template) n.tags = [...template.tags]
    openEditor(n)
  }

  function createFromTemplate(template: Note) {
    setDrawer(false)
    setTemplateMenu(false)
    const n = newNote(
      fillTemplate(template.body, "", new Date(), dailyFormat)
    )
    n.folder = folder && folder !== TEMPLATES_FOLDER
      ? folder
      : "Входящие"
    n.tags = [...template.tags]
    openEditor(n)
  }

  // Новая заметка по несуществующей [[ссылке]]: заголовок уже
  // задан, сохранение — обычным автосейвом редактора.
  function createTitled(title: string) {
    const n = newNote()
    n.title = title
    n.folder = folder || "Входящие"
    openEditor(n)
  }

  const parsedQuery = useMemo(
    () => parseSearchQuery(deferredQuery),
    [deferredQuery]
  )

  const selection = useMemo(() => {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
    const filtered = vault.notes.filter(n => {
      if (page === "trash") {
        if (!n.deleted) return false
      } else if (page === "archive") {
        if (!n.archived || n.deleted) return false
      } else if (n.deleted || n.archived) {
        return false
      }

      if (page === "favorites" && !n.pinned) {
        return false
      }

      if (
        (page === "links" || onlyWithLinks) &&
        !/https?:\/\/\S+/i.test(n.body)
      ) {
        return false
      }

      // Шаблоны по умолчанию не шумят в списках и поиске, но в
      // своей папке и в архиве/корзине видны всегда.
      if (
        !showTemplates &&
        isTemplate(n) &&
        folder !== TEMPLATES_FOLDER &&
        page !== "archive" &&
        page !== "trash"
      ) {
        return false
      }

      if (folder === "__inbox__") {
        if (!isInboxNote(n)) return false
      } else if (folder && !noteMatchesSection(n, folder)) {
        return false
      }

      if (colorFilter && n.color !== colorFilter) {
        return false
      }

      if (onlyWithImages && !n.images.length) {
        return false
      }

      if (onlyWithTasks && !noteTaskProgress(n).total) {
        return false
      }

      if (onlyRecent7d && n.created < sevenDaysAgo) {
        return false
      }

      if (onlyUntagged && !isInboxNote(n)) {
        return false
      }

      return noteMatchesQuery(n, parsedQuery)
    })

    return sortNotes(filtered, {
      field: page === "feed" ? "created" : sortField,
      dir: sortDir,
      pinnedFirst: page !== "feed"
    })
  }, [
    vault.notes,
    page,
    showTemplates,
    folder,
    colorFilter,
    onlyWithImages,
    onlyWithTasks,
    onlyWithLinks,
    onlyRecent7d,
    onlyUntagged,
    parsedQuery,
    sortField,
    sortDir
  ])

  const pinnedSelection = useMemo(
    () =>
      sortNotes(
        active.filter(n => n.pinned && (showTemplates || !isTemplate(n))),
        { field: sortField, dir: sortDir, pinnedFirst: false }
      ),
    [active, showTemplates, sortField, sortDir]
  )

  const links = useMemo(
    () =>
      page === "links"
        ? [...new Map(
            selection.flatMap(n =>
              [...n.body.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)]
                .map(m => {
                  const url = m[0].replace(/[.,;:!?]+$/, "")
                  return [url, { url, note: n }] as const
                })
            )
          ).values()]
        : [],
    [page, selection]
  )

  const currentTitle = folder ||
    navigation.find(n => n.id === page)?.name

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
          if (!confirm(
            "Найдено осиротевших объектов: " + plan.deleteIds.length +
            " (" + formatBytes(plan.bytes) + "). Удалить их из облака? " +
            "Живые заметки, вложения и миниатюры не затрагиваются. " +
            "Чистка идёт маленькими пачками и может занять время."
          )) {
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
      alert(result.broken.length
        ? "Повреждено или недоступно объектов: " + result.broken.length + " из " + result.total
        : "Все объекты на месте и расшифровываются: " + result.total)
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
          await backupChunkedZip(session, hydrated)
        } else {
          throw err
        }
      }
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
    if (!confirm(
      "ZIP содержит незашифрованные " +
      "заметки и изображения. Продолжить?"
    )) {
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

  // Стабильные колбэки карточек: инлайн-стрелки в renderCard
  // пробивали React.memo NoteCard, и каждое изменение (удаление
  // одной заметки) перерисовывало все ~120 видимых карточек.
  const cardHandlersRef = useRef<any>(null)
  useCardSwipe((id, action) => {
    const note = notesById.get(id)
    if (!note || note.deleted) return
    cardHandlersRef.current[action](note)
    if (action === "archive") {
      setToast({ text: note.archived ? "Возвращено из архива" : "Заметка в архиве",
        undo: () => patch({ ...note, archived: !note.archived }, { archived: note.archived }) })
    }
  })
  useReminders(vault.notes, note =>
    setToast({ text: "⏰ " + (note.title || "Напоминание"), note }))

  // Быстрые действия со значка приложения.
  useEffect(() => {
    const action = new URLSearchParams(location.search).get("action")
    if (!action) return
    history.replaceState(null, "", location.pathname + location.hash)
    if (action === "new") create()
    else if (action === "daily") openDaily()
    else if (action === "tasks") go("tasks")
  }, [])
  cardHandlersRef.current = {
    open: (note: Note, shiftKey: boolean) => {
      if (!selectMode) openNote(note)
      else if (shiftKey) bulk.selectRange(selection.map(x => x.id), note.id)
      else bulk.toggle(note.id)
    },
    toggleTask,
    selectTag: (tag: string) => { go("cards"); setFolder(tag) },
    setColor: (note: Note, color: Note["color"]) => patch(note, { color }),
    pin: (note: Note) => patch(note, { pinned: !note.pinned }),
    archive: (note: Note) => patch(note, { archived: !note.archived }),
    trash: (note: Note) => {
      patch(note, { deleted: true })
      setToast({ text: "Заметка в корзине", undo: () => patch({ ...note, deleted: true }, { deleted: false }) })
    },
    restore: (note: Note) => patch(note, { deleted: false }),
    deleteForever: (id: string) => {
      if (confirm("Удалить безвозвратно?")) deleteForever(id)
    }
  }
  const cardOnOpen = useCallback((n: Note, s: boolean) => cardHandlersRef.current.open(n, s), [])
  const cardOnToggleTask = useCallback((a: string, b: string) => cardHandlersRef.current.toggleTask(a, b), [])
  const cardOnSelectTag = useCallback((t: string) => cardHandlersRef.current.selectTag(t), [])
  const cardOnSetColor = useCallback((n: Note, c: Note["color"]) => cardHandlersRef.current.setColor(n, c), [])
  const cardOnTogglePin = useCallback((n: Note) => cardHandlersRef.current.pin(n), [])
  const cardOnToggleArchive = useCallback((n: Note) => cardHandlersRef.current.archive(n), [])
  const cardOnTrash = useCallback((n: Note) => cardHandlersRef.current.trash(n), [])
  const cardOnRestore = useCallback((n: Note) => cardHandlersRef.current.restore(n), [])
  const cardOnDeleteForever = useCallback((id: string) => cardHandlersRef.current.deleteForever(id), [])

  function renderCard(n: Note) {
    const isList = viewMode === "list" && page !== "feed" && page !== "home"
    return (
      <NoteCard
        key={n.id}
        note={n}
        isList={isList}
        isTrash={page === "trash" || n.deleted}
        selectMode={selectMode}
        selected={bulk.selected.has(n.id)}
        colorMenuOpen={colorMenuId === n.id}
        onOpen={cardOnOpen}
        onToggleTask={cardOnToggleTask}
        onSelectTag={cardOnSelectTag}
        onToggleColorMenu={setColorMenuId}
        onSetColor={cardOnSetColor}
        onTogglePin={cardOnTogglePin}
        onToggleArchive={cardOnToggleArchive}
        onTrash={cardOnTrash}
        onRestore={cardOnRestore}
        onDeleteForever={cardOnDeleteForever}
      />
    )
  }

  function renderTask(
    task: ReturnType<typeof tasksFromNote>[number]
  ) {
    const note = notesById.get(task.noteId)

    if (!note) return null

    if (editingTaskId === task.id) {
      return (
        <TaskInlineEditor
          key={task.id}
          task={task}
          busy={busy}
          onSave={update => editTask(task.noteId, task.id, update)}
          onCancel={() => setEditingTaskId(null)}
        />
      )
    }

    const isOverdue = !task.done && Boolean(task.due && task.due < todayStr)
    const isToday = !task.done && task.due === todayStr

    return (
      <div className={"task" + (task.done ? " is-done" : "")} key={task.id}>
        <input
          type="checkbox"
          disabled={busy}
          checked={task.done}
          onChange={() => toggleTask(
            task.noteId,
            task.id
          )}
        />

        <button
          className={"task-title" + (task.done ? " task-done" : "")}
          onClick={() => openEditor(note)}
        >
          {task.title || "Без текста"}
        </button>

        <div className="task-meta">
          {task.priority > 0 && (
            <span
              className={"task-prio prio-" + task.priority}
              title="Приоритет"
            >
              {["", "!", "!!", "!!!"][task.priority]}
            </span>
          )}
          {task.repeat && (
            <span
              className="repeat-pill"
              title={"Повтор: " + formatRepeatLabel(task.repeat)}
            >
              <Repeat size={11} />
              {formatRepeatLabel(task.repeat)}
            </span>
          )}
          {task.due && (
            <span
              className="due-pill"
              data-overdue={isOverdue}
              data-today={isToday}
            >
              📅 {isToday ? "Сегодня" : task.due.split("-").reverse().join(".")}
            </span>
          )}
          <button
            type="button"
            className="task-edit-btn"
            title="Изменить задачу"
            aria-label="Изменить задачу"
            onClick={() => setEditingTaskId(task.id)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="task-edit-btn"
            title="Удалить задачу"
            aria-label="Удалить задачу"
            onClick={() => removeTask(task.noteId, task.id)}
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            className="task-note-link"
            title={"Открыть заметку: " + noteTitle(note)}
            onClick={() => openNote(note)}
          >
            {noteTitle(note)}
          </button>
        </div>
      </div>
    )
  }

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

  const bulkToolbar = selectMode ? (
    <div className="bulk-bar" role="toolbar" aria-label="Массовые действия">
      <strong>Выбрано: {bulk.count}</strong>
      <button
        disabled={busy || !selection.length}
        onClick={() => bulk.selectAll(selection.map(n => n.id))}
      >
        Все
      </button>
      <button disabled={busy || !bulk.count} onClick={bulk.clear}>
        Сброс
      </button>
      <span className="bulk-sep" />
      {page === "trash" ? (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: false }))}
          >
            <RotateCcw size={14} /> Вернуть
          </button>
          <button
            className="danger"
            disabled={busy || !bulk.count}
            onClick={bulkDeleteForever}
          >
            <Trash2 size={14} /> Навсегда
          </button>
        </>
      ) : page === "archive" ? (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ archived: false }))}
          >
            <RotateCcw size={14} /> Из архива
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: true }))}
          >
            <Trash2 size={14} /> В корзину
          </button>
        </>
      ) : (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ pinned: true }))}
          >
            <Pin size={14} /> Закрепить
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ archived: true }))}
          >
            <Archive size={14} /> Архив
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: true }))}
          >
            <Trash2 size={14} /> Корзина
          </button>
        </>
      )}
      {page !== "trash" && (
        <>
          <span className="bulk-sep" />
          <label className="bulk-field">
            Папка
            <select
              disabled={busy || !bulk.count}
              value=""
              onChange={e => {
                if (e.target.value) bulkApply(() => ({ folder: e.target.value }))
              }}
            >
              <option value="">—</option>
              {[...new Set(["Входящие", ...folders])].map(f => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </label>
          <span className="bulk-tag">
            <input
              disabled={busy || !bulk.count}
              value={bulkTag}
              placeholder="тег"
              autoComplete="off"
              spellCheck={false}
              onChange={e => setBulkTag(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") bulkAddTag() }}
            />
            <button
              disabled={busy || !bulk.count || !bulkTag.trim()}
              onClick={bulkAddTag}
            >
              + Тег
            </button>
          </span>
        </>
      )}
    </div>
  ) : null

  const quickFiltersPanel =
    filtersOpen || activeFilterCount > 0 ? (
      <div className="quick-filters-bar">
        <div className="color-filter-dots" role="group" aria-label="Фильтр по цвету">
          <button
            type="button"
            className={"filter-pill" + (!colorFilter ? " active" : "")}
            onClick={() => setColorFilter("")}
          >
            Все
          </button>
          {(
            [
              ["amber", "Янтарный"],
              ["green", "Зелёный"],
              ["blue", "Синий"],
              ["violet", "Фиолетовый"],
              ["rose", "Розовый"]
            ] as const
          ).map(([c, label]) => (
            <button
              key={c}
              type="button"
              title={label}
              aria-label={label}
              className={"color-dot-btn dot-" + c + (colorFilter === c ? " active" : "")}
              onClick={() => setColorFilter(cur => (cur === c ? "" : c))}
            />
          ))}
        </div>
        <button
          type="button"
          className={"filter-pill" + (onlyWithLinks ? " active" : "")}
          onClick={() => setOnlyWithLinks(v => !v)}
        >
          <Link2 size={12} /> Ссылки
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyWithImages ? " active" : "")}
          onClick={() => setOnlyWithImages(v => !v)}
        >
          <ImageIcon size={12} /> Фото
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyWithTasks ? " active" : "")}
          onClick={() => setOnlyWithTasks(v => !v)}
        >
          <ListChecks size={12} /> Задачи
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyRecent7d ? " active" : "")}
          onClick={() => setOnlyRecent7d(v => !v)}
        >
          <Clock size={12} /> 7 дней
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyUntagged ? " active" : "")}
          onClick={() => setOnlyUntagged(v => !v)}
        >
          Без раздела
        </button>
        {activeFilterCount > 0 && (
          <button
            type="button"
            className="muted"
            onClick={() => {
              setColorFilter("")
              setOnlyWithImages(false)
              setOnlyWithTasks(false)
              setOnlyWithLinks(false)
              setOnlyRecent7d(false)
              setOnlyUntagged(false)
            }}
          >
            Сбросить
          </button>
        )}
      </div>
    ) : null

  const statusBanners = (
    <>
      {error && (
        <div className="error">
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Закрыть">×</button>
        </div>
      )}
      {!!session.v2?.damaged?.length && (
        <div className="sync-banner">
          <span>Не открылись заметки: {session.v2.damaged.length}. Ссылки на них сохранены, в экспорт и копию они не попадут.</span>
        </div>
      )}
      <SavedSearches
        searches={vault.searches ?? []}
        query={query}
        onPick={setQuery}
        onChange={searches => void change(v => ({ ...v, searches })).catch(() => {})}
      />

      {pendingOffer > 0 && (
        <div className="sync-banner">
          <span>Неотправленные изменения с прошлого запуска: {pendingOffer}.</span>
          <button className="primary" disabled={busy} onClick={() => void retryPending()}>
            Отправить
          </button>
        </div>
      )}
      {conflict && !showConflicts && (
        <div className="sync-banner">
          <span>Конфликт синхронизации ({conflict.result.conflicts.length}).</span>
          <button className="primary" disabled={busy} onClick={() => setShowConflicts(true)}>
            Решить
          </button>
        </div>
      )}
    </>
  )

  return (
    <div className="app-shell">
      {drawer && (
        <div className="backdrop" onClick={() => setDrawer(false)} />
      )}

      {/* ── Левая навигационная панель (4 раздела + папки + теги) ── */}
      <SidebarRail
  active={active}
  assignNoteToSection={assignNoteToSection}
  busy={busy}
  cloudStats={cloudStats}
  create={create}
  createFromTemplate={createFromTemplate}
  drawer={drawer}
  mini={railMini}
  toggleMini={() => setRailMini(v => !v)}
  folderTree={folderTree}
  moveToFolder={moveToFolder}
  dropFolder={dropFolder}
  sectionPrefs={vault.sectionPrefs}
  setSectionPrefs={(sectionPrefs: Vault["sectionPrefs"]) =>
    void change(v => ({ ...v, sectionPrefs })).catch(() => {})}
  folder={folder}
  foldersOpen={foldersOpen}
  go={go}
  inboxCount={inboxCount}
  isNotesSection={isNotesSection}
  openDaily={openDaily}
  openTasks={openTasks}
  page={page}
  sectionList={sectionList}
  setDrawer={setDrawer}
  setFolder={setFolder}
  setFolderDialog={setFolderDialog}
  setFoldersOpen={setFoldersOpen}
  setPaletteOpen={setPaletteOpen}
  setSettingsTab={setSettingsTab}
  setTemplateMenu={setTemplateMenu}
  size={size}
  syncInfo={syncInfo}
  templateMenu={templateMenu}
  togglePinSection={togglePinSection}
  vault={vault}
/>

      {/* ── Основная рабочая область ── */}
      <main className="main-shell">
        {isDesktop && openTabIds.length > 0 && (
          <div className="note-tabs" role="tablist" aria-label="Открытые заметки">
            {openTabIds.map(id => {
              const note = notesById.get(id)
              const title = tabTitles[id]?.trim()
                || (note
                  ? noteTitle(note)
                  : editor?.id === id
                    ? noteTitle(editor)
                    : "Новая заметка")
              return (
                <div
                  key={id}
                  role="tab"
                  aria-selected={editor?.id === id}
                  className={
                    "note-tab" +
                    (editor?.id === id ? " is-active" : "") +
                    (note?.archived || note?.deleted ? " is-muted" : "")
                  }
                  title={title}
                  onClick={() => {
                    const target = notesById.get(id) ?? tabDrafts.current.get(id)
                    if (target && editor?.id !== id) openEditor(target)
                  }}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault()
                      closeTabById(id)
                    }
                  }}
                >
                  <span className="note-tab-title">{title}</span>
                  <button
                    type="button"
                    className="note-tab-close"
                    aria-label={"Закрыть вкладку: " + title}
                    onClick={e => {
                      e.stopPropagation()
                      closeTabById(id)
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
        {useSplitPane ? (
          <div className="split-workspace">
            {/* Колонка 2: список заметок */}
            <section className="notes-pane" aria-label="Список заметок">
              <div className="pane-header">
                <div className="pane-search">
                  <Search size={14} />
                  <input
                    ref={searchRef}
                    value={query}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={folder ? `В «${folder}»…` : "Поиск…"}
                    onChange={e => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Очистить"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className={
                    "pane-icon-btn" +
                    (filtersOpen || activeFilterCount > 0 ? " is-active" : "")
                  }
                  title="Сортировка и фильтры"
                  onClick={() => setFiltersOpen(v => !v)}
                >
                  <SlidersHorizontal size={15} />
                </button>

                <button
                  type="button"
                  className={"pane-icon-btn" + (selectMode ? " is-active" : "")}
                  title="Выбрать несколько"
                  onClick={() => {
                    if (selectMode) bulk.clear()
                    setSelectMode(!selectMode)
                  }}
                >
                  <CheckSquare size={15} />
                </button>

                <button
                  type="button"
                  className="pane-icon-btn"
                  title="Переключить на сетку карточек"
                  onClick={() => setNotesLayout("grid")}
                >
                  <LayoutGrid size={15} />
                </button>
              </div>

              <div className="scope-tabs" role="tablist">
                {notesScopeTabs.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    className={activeScopeId === t.id && !folder ? "is-active" : ""}
                    onClick={() => {
                      setFolder("")
                      setPage(t.id)
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {folder && (
                <div className="pane-quick-add">
                  <span className="filter-chip">
                    <Folder size={12} />
                    {folder === "__inbox__" ? "Входящие" : folder}
                    <button type="button" onClick={() => setFolder("")}>
                      <X size={12} />
                    </button>
                  </span>
                </div>
              )}

              <div className="pane-quick-add">
                <input
                  disabled={busy}
                  value={quick}
                  spellCheck={false}
                  placeholder="+ Быстрая заметка или задача (Enter)…"
                  onChange={e => setQuick(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && !e.shiftKey && quick.trim()) {
                      e.preventDefault()
                      run(addQuick("note"))
                    }
                  }}
                />
                {quick.trim() && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      title="Сохранить как задачу"
                      onClick={() => run(addQuick("task"))}
                    >
                      <ListChecks size={14} />
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => run(addQuick("note"))}
                    >
                      <Plus size={14} />
                    </button>
                  </>
                )}
              </div>

              {(filtersOpen || activeFilterCount > 0) && (
                <div className="pane-controls-drawer">
                  <div className="sort-control full">
                    <select
                      className="flex"
                      aria-label="Сортировка"
                      value={sortField}
                      onChange={e => setSortField(e.target.value as SortField)}
                    >
                      <option value="created">По дате создания</option>
                      <option value="updated">По дате изменения</option>
                      <option value="title">По названию</option>
                    </select>
                    <button
                      type="button"
                      title={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                      onClick={() => setSortDir(d => (d === "desc" ? "asc" : "desc"))}
                    >
                      {sortDir === "desc"
                        ? <ArrowDownWideNarrow size={15} />
                        : <ArrowUpNarrowWide size={15} />}
                    </button>
                  </div>
                  {quickFiltersPanel}
                </div>
              )}

              {bulkToolbar}

              <div className="notes-scroll" ref={listScrollRef} onScroll={onListScroll}>
                {selection.slice(0, visibleCount).map(n => (
                  <NoteRow
                    key={n.id}
                    note={n}
                    active={editor?.id === n.id}
                    selectMode={selectMode}
                    selected={bulk.selected.has(n.id)}
                    onClick={e => {
                      if (!selectMode) openEditor(n)
                      else if (e.shiftKey)
                        bulk.selectRange(selection.map(x => x.id), n.id)
                      else bulk.toggle(n.id)
                    }}
                  />
                ))}

                {!selection.length && (
                  <p className="muted" style={{ padding: "24px 12px", textAlign: "center" }}>
                    Заметок нет
                  </p>
                )}

                {selection.length > visibleCount && (
                  <div className="load-more">
                    <button
                      className="outlined"
                      onClick={() => setVisibleCount(c => c + 60)}
                    >
                      Показать ещё ({selection.length - visibleCount})
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Колонка 3: встроенный живой редактор или обзор дня */}
            <section className="editor-pane">
              {(error || pendingOffer > 0 || (conflict && !showConflicts)) && (
                <div style={{ padding: "12px 20px 0" }}>{statusBanners}</div>
              )}

              {editor ? (
                <Editor
                  key={editor.id}
                  inline
                  session={session}
                  allTags={allTagNames}
                  allFolders={folders}
                  note={editor}
                  exists={notesById.has(editor.id)}
                  close={closeEditor}
                  save={putNow}
                  notes={vault.notes}
                  onOpenNote={openNote}
                  onCreateNote={createTitled}
                  saveWithRename={renameNow}
                  onDeleteForever={deleteForever}
                  canBack={navHistory.index > 0}
                  canForward={navHistory.index >= 0 && navHistory.index < navHistory.ids.length - 1}
                  onBack={goBack}
                  onForward={goForward}
                  onDraftTitle={(id, title) =>
                    setTabTitles(prev =>
                      prev[id] === title ? prev : { ...prev, [id]: title })}
                />
              ) : (
                <div className="overview-canvas">
                  <div className="overview-head">
                    <h2>
                      {new Date().toLocaleDateString("ru-RU", {
                        weekday: "long",
                        day: "numeric",
                        month: "long"
                      })}
                    </h2>
                    <p className="muted">
                      Заметок: {active.length} · Открытых задач: {openTasks.length}
                      {pinnedCount > 0 ? ` · Закреплено: ${pinnedCount}` : ""}
                    </p>
                  </div>

                  <div className="overview-actions">
                    <button type="button" className="overview-tile" onClick={create}>
                      <Plus size={18} className="accent" />
                      <strong>Новая заметка</strong>
                      <small>Открыть чистый лист</small>
                    </button>
                    <button type="button" className="overview-tile" onClick={openDaily}>
                      <CalendarDays size={18} className="accent" />
                      <strong>Заметка дня</strong>
                      <small>Дневник на сегодня</small>
                    </button>
                    <button
                      type="button"
                      className="overview-tile"
                      onClick={() => setPaletteOpen(true)}
                    >
                      <Command size={18} className="accent" />
                      <strong>Командная палитра</strong>
                      <small>Быстрый поиск Ctrl+K</small>
                    </button>
                    <button
                      type="button"
                      className="overview-tile"
                      onClick={() => go("tasks")}
                    >
                      <ListChecks size={18} className="accent" />
                      <strong>Менеджер задач</strong>
                      <small>Список, Kanban, Календарь</small>
                    </button>
                  </div>

                  {openTasks.length > 0 && (
                    <section className="panel">
                      <div className="row" style={{ marginBottom: 8 }}>
                        <h3 style={{ margin: 0 }}>Ближайшие задачи</h3>
                        <div className="spacer" />
                        <button onClick={() => go("tasks")}>Все задачи →</button>
                      </div>
                      {openTasks.slice(0, 7).map(renderTask)}
                    </section>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : (
          /* ── Однопанельный режим (Сетка, Задачи, Граф, Ссылки, Настройки, Мобильный) ── */
          <div className="page-scroll" ref={listScrollRef} onScroll={onListScroll}>
            <header className="topbar">
              <button
                type="button"
                className="mobile-only"
                onClick={() => setDrawer(true)}
                aria-label="Меню"
              >
                <Menu size={20} />
              </button>

              <div className="topbar-search">
                <Search size={15} />
                <input
                  ref={searchRef}
                  value={query}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="Поиск по заметкам…"
                  onChange={e => {
                    if (!isNotesSection) setPage("cards")
                    setQuery(e.target.value)
                  }}
                />
                {query ? (
                  <button onClick={() => setQuery("")} aria-label="Очистить">
                    <X size={14} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="desktop-only"
                    onClick={() => setPaletteOpen(true)}
                    title="Командная палитра (Ctrl+K)"
                  >
                    <kbd>Ctrl K</kbd>
                  </button>
                )}
              </div>

              <div className="spacer" />

              <button
                type="button"
                className="primary desktop-only"
                onClick={create}
              >
                <Plus size={16} />
                Заметка
              </button>
            </header>

            <div className={"page-body" + (isNotesSection && page !== "links" && page !== "feed" ? " page-body-wide" : "")}>
              {statusBanners}

              {isNotesSection && (
                <>
                  <div className="page-head">
                    <div className="page-head-title">
                      {folder && folder !== "__inbox__" && folder.includes("/") ? (
                        <nav className="breadcrumbs" aria-label="Путь раздела">
                          <button type="button" onClick={() => setFolder("")}>
                            Заметки
                          </button>
                          {folder.split("/").map((part, i, arr) => {
                            const target = arr.slice(0, i + 1).join("/")
                            const isLast = i === arr.length - 1
                            return (
                              <span key={target} className="breadcrumb-seg">
                                <ChevronRight size={14} className="muted" />
                                {isLast ? (
                                  <strong>{part}</strong>
                                ) : (
                                  <button type="button" onClick={() => setFolder(target)}>
                                    {part}
                                  </button>
                                )}
                              </span>
                            )
                          })}
                        </nav>
                      ) : (
                        <h1>
                          {folder === "__inbox__"
                            ? "Входящие"
                            : folder ||
                              (page === "archive"
                                ? "Архив"
                                : page === "trash"
                                  ? "Корзина"
                                  : page === "favorites"
                                    ? "Избранное"
                                    : "Заметки")}
                        </h1>
                      )}
                      <span className="page-count">
                        {page === "links" ? links.length : selection.length}
                      </span>
                    </div>

                    <div className="page-head-controls">
                      {page !== "links" && (
                        <>
                          <div className="sort-control">
                            <select
                              aria-label="Поле сортировки"
                              value={page === "feed" ? "created" : sortField}
                              disabled={page === "feed"}
                              onChange={e => setSortField(e.target.value as SortField)}
                            >
                              <option value="created">По созданию</option>
                              <option value="updated">По изменению</option>
                              <option value="title">По названию</option>
                            </select>
                            <button
                              type="button"
                              title={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                              onClick={() =>
                                setSortDir(d => (d === "desc" ? "asc" : "desc"))
                              }
                            >
                              {sortDir === "desc"
                                ? <ArrowDownWideNarrow size={15} />
                                : <ArrowUpNarrowWide size={15} />}
                            </button>
                          </div>

                          {isDesktop && (
                            <div className="view-toggle" role="group" aria-label="Вид">
                              <button
                                type="button"
                                className={notesLayout === "split" ? "is-active" : ""}
                                title="Две панели (список + редактор)"
                                onClick={() => {
                                  setNotesLayout("split")
                                  if (page === "feed") setPage("cards")
                                }}
                              >
                                <Columns2 size={15} />
                              </button>
                              <button
                                type="button"
                                className={
                                  notesLayout === "grid" && page !== "feed"
                                    ? "is-active"
                                    : ""
                                }
                                title="Сетка карточек"
                                onClick={() => {
                                  setNotesLayout("grid")
                                  if (page === "feed") setPage("cards")
                                }}
                              >
                                <LayoutGrid size={15} />
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            className={
                              "select-toggle" +
                              (filtersOpen || activeFilterCount > 0 ? " is-active" : "")
                            }
                            onClick={() => setFiltersOpen(v => !v)}
                          >
                            <SlidersHorizontal size={14} />
                            Фильтры
                            {activeFilterCount > 0 && (
                              <span className="filter-count-dot">{activeFilterCount}</span>
                            )}
                          </button>

                          <button
                            type="button"
                            className={"select-toggle" + (selectMode ? " is-active" : "")}
                            onClick={() => {
                              if (selectMode) bulk.clear()
                              setSelectMode(!selectMode)
                            }}
                          >
                            <CheckSquare size={14} />
                            {selectMode ? "Готово" : "Выбрать"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div
                    className="scope-tabs"
                    style={{ padding: "0 0 10px", marginBottom: 14 }}
                  >
                    {notesScopeTabs.map(t => (
                      <button
                        key={t.id}
                        type="button"
                        className={activeScopeId === t.id && !folder ? "is-active" : ""}
                        onClick={() => {
                          setFolder("")
                          setPage(t.id)
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {(folder || query.trim()) && (
                    <div className="active-filters">
                      {folder && (
                        <span className="filter-chip">
                          <Folder size={12} /> {folder}
                          <button type="button" onClick={() => setFolder("")}>
                            <X size={12} />
                          </button>
                        </span>
                      )}
                      {query.trim() && (
                        <span className="filter-chip">
                          <Search size={12} /> {query.trim()}
                          <button type="button" onClick={() => setQuery("")}>
                            <X size={12} />
                          </button>
                        </span>
                      )}
                    </div>
                  )}

                  {page !== "links" && quickFiltersPanel}
                  {bulkToolbar}

                  {page !== "links" && page !== "trash" && page !== "archive" && (
                    <QuickComposer
                      defaultFolder={activeFolder}
                      defaultTag={
                        folder &&
                        folder !== "__inbox__" &&
                        !vault.folders.some(f => f.path === folder)
                          ? folder
                          : undefined
                      }
                      onSave={note => run(put(note))}
                      onOpenFullEditor={create}
                    />
                  )}

                  {page === "links" ? (
                    <section className="panel">
                      {links.map(({ url, note }) => (
                        <div className="link-row" key={url}>
                          <Link2 size={15} className="muted" />
                          <div className="link-main">
                            <a href={url} target="_blank" rel="noopener noreferrer">
                              {(() => {
                                try {
                                  return new URL(url).hostname
                                } catch {
                                  return url
                                }
                              })()}
                            </a>
                            <small>{url}</small>
                          </div>
                          <button onClick={() => openEditor(note)}>
                            {noteTitle(note)}
                          </button>
                        </div>
                      ))}
                      {!links.length && (
                        <p className="muted">Ссылок пока нет.</p>
                      )}
                    </section>
                  ) : page === "feed" ? (
                    <>
                      <div className="feed">
                        {selection.slice(0, visibleCount).map(renderCard)}
                        {!selection.length && (
                          <p className="muted">Здесь пока пусто.</p>
                        )}
                      </div>
                      {selection.length > visibleCount && (
                        <div className="load-more">
                          <button
                            className="outlined"
                            onClick={() => setVisibleCount(c => c + 120)}
                          >
                            Показать ещё ({selection.length - visibleCount})
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      {(() => {
                        const visible = selection.slice(0, visibleCount)
                        const splitPinned =
                          activeScopeId === "cards" &&
                          visible.some(n => n.pinned) &&
                          visible.some(n => !n.pinned)

                        if (splitPinned) {
                          const pinnedList = visible.filter(n => n.pinned)
                          const otherList = visible.filter(n => !n.pinned)
                          return (
                            <>
                              <div className="keep-section-label">Закреплённые</div>
                              <MasonryGrid
                                items={pinnedList}
                                getKey={n => n.id}
                                renderItem={renderCard}
                              />
                              <div className="keep-section-label">Другие заметки</div>
                              <MasonryGrid
                                items={otherList}
                                getKey={n => n.id}
                                renderItem={renderCard}
                              />
                            </>
                          )
                        }

                        return visible.length ? (
                          <MasonryGrid
                            items={visible}
                            getKey={n => n.id}
                            renderItem={renderCard}
                          />
                        ) : (
                          <p className="muted">Здесь пока пусто.</p>
                        )
                      })()}
                      {selection.length > visibleCount && (
                        <div className="load-more">
                          <button
                            className="outlined"
                            onClick={() => setVisibleCount(c => c + 120)}
                          >
                            Показать ещё ({selection.length - visibleCount})
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {page === "tasks" && (
                <TaskCalendar
                  tasks={openTasks}
                  onOpen={id => {
                    const note = notesById.get(id)
                    if (note) openNote(note)
                  }}
                />
              )}
              {page === "tasks" && <TasksView
  addQuick={addQuick}
  addTaskToNote={addTaskToNote}
  busy={busy}
  doneTasks={doneTasks}
  editTask={editTask}
  inlineTaskDraft={inlineTaskDraft}
  notesById={notesById}
  openNote={openNote}
  openTasks={openTasks}
  quick={quick}
  renderTask={renderTask}
  rescheduleAllOverdue={rescheduleAllOverdue}
  run={run}
  setEditor={setEditor}
  setInlineTaskDraft={setInlineTaskDraft}
  setQuick={setQuick}
  setShowDoneTasks={setShowDoneTasks}
  setTaskFilter={setTaskFilter}
  setTasksView={setTasksView}
  showDoneTasks={showDoneTasks}
  taskFilter={taskFilter}
  taskGroups={taskGroups}
  tasks={tasks}
  tasksView={tasksView}
  todayStr={todayStr}
  toggleTask={toggleTask}
/>}

              {page === "graph" && (
                <>
                  <div className="page-head">
                    <div className="page-head-title">
                      <h1>Граф знаний</h1>
                    </div>
                  </div>
                  <section className="panel">
                    <Graph
                      notes={vault.notes}
                      templates={showTemplates}
                      open={id => {
                        const target = notesById.get(id)
                        if (target) openEditor(target)
                      }}
                    />
                  </section>
                </>
              )}

              {page === "settings" && (
                <SettingsView
                  tab={settingsTab}
                  onTab={setSettingsTab}
                  theme={theme}
                  setTheme={setTheme}
                  start={start}
                  setStart={setStart}
                  notesLayout={notesLayout}
                  setNotesLayout={setNotesLayout}
                  editorNumbers={editorNumbers}
                  setEditorNumbers={setEditorNumbers}
                  editorFont={editorFont}
                  setEditorFont={setEditorFont}
                  dailyFormat={dailyFormat}
                  setDailyFormat={setDailyFormat}
                  showTemplates={showTemplates}
                  setShowTemplates={setShowTemplates}
                  trusted={trusted}
                  minutes={minutes}
                  setMinutes={setMinutes}
                  lock={lock}
                  setError={setError}
                  busy={busy}
                  cloudStats={cloudStats}
                  size={size}
                  notes={vault.notes}
                  imagesCount={imagesCount}
                  imagesBytes={imagesBytes}
                  trashBytes={trashBytes}
                  dataTask={dataTask}
                  makeBackup={makeBackup}
                  verifyVault={verifyVault}
                  makeExport={makeExport}
                  onImport={added =>
                    change(v => ({ ...v, notes: [...v.notes, ...added] }))
                  }
                  importFolderCount={importFolderCount}
                  emptyNoteCount={emptyNoteCount}
                  onCleanImportFolders={cleanImportFolders}
                  onTrashEmptyNotes={trashEmptyNotes}
                  collectGarbage={collectGarbage}
                  cleanupMessage={cleanupMessage}
                  syncInfo={syncInfo}
                  revision={session.envelope.revision}
                  kdf={session.envelope.kdf}
                  inboxPublicPem={vault.inboxKey?.publicPem}
                  onEnableSealedInbox={enableSealedInbox}
                  pullInbox={pullInbox}
                  widgetEnabled={Boolean(vault.widgetKey)}
                  onConnectWidget={connectWidget}
                  onReissueWidget={connectWidget}
                  onDisableWidget={disableWidget}
                  onRekey={performRekey}
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* ── Мобильная навигация ── */}
      <button
        className="fab-new"
        onClick={create}
        aria-label="Новая заметка"
        title="Новая заметка"
      >
        <Plus size={22} />
      </button>

      <nav className="bottom-nav" aria-label="Мобильная навигация">
        <button
          className={isNotesSection ? "is-active" : ""}
          onClick={() => go("cards")}
        >
          <FileText size={19} /> Заметки
        </button>
        <button
          className={page === "tasks" ? "is-active" : ""}
          onClick={() => go("tasks")}
        >
          <ListChecks size={19} /> Задачи
        </button>
        <button
          className={page === "graph" ? "is-active" : ""}
          onClick={() => go("graph")}
        >
          <Waypoints size={19} /> Граф
        </button>
        <button onClick={() => setDrawer(true)}>
          <Menu size={19} /> Ещё
        </button>
      </nav>

      {/* ── Модальные диалоги ── */}
      {conflict && showConflicts && (
        <Conflicts
          conflicts={conflict.result.conflicts}
          choices={conflict.choices}
          remoteDeviceName={remoteDeviceName || undefined}
          busy={busy}
          onChoice={(signature, choice) =>
            setConflict(current =>
              current
                ? { ...current, choices: { ...current.choices, [signature]: choice } }
                : current
            )
          }
          onApply={() => run(applyConflicts())}
          onLater={() => setShowConflicts(false)}
        />
      )}

      {gallery && (
        <Gallery
          session={session}
          images={gallery.images}
          index={gallery.index}
          close={() => setGallery(null)}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button onClick={() => { toast.undo!(); setToast(null) }}>Вернуть</button>
          )}
          {toast.note && (
            <button
              onClick={() => {
                openEditor(toast.note!)
                setToast(null)
              }}
            >
              Открыть
            </button>
          )}
          <button onClick={() => setToast(null)} aria-label="Закрыть">×</button>
        </div>
      )}

      {folderDialog && (
        <FolderDialog
          state={folderDialog}
          vault={{ notes: active, folders: vault.folders }}
          onClose={() => setFolderDialog(null)}
          onCreate={(parent, name) =>
            folderOp(v =>
              createFolder(v, parent ? parent + "/" + name.trim() : name.trim())
            )
          }
          onRename={(path, name) => {
            const parent = path.split("/").slice(0, -1).join("/")
            const target = parent ? parent + "/" + name.trim() : name.trim()
            folderOp(v => moveFolder(v, path, target))
            followFolder(path, target)
          }}
          onMove={(path, parent) => {
            const leaf = path.split("/").pop()!
            const target = parent ? parent + "/" + leaf : leaf
            folderOp(v => moveFolderInto(v, path, parent))
            followFolder(path, target)
          }}
          onColor={(path, color) => folderOp(v => setFolderColor(v, path, color))}
          onDelete={(path, mode) => {
            folderOp(v => deleteFolder(v, path, mode))
            if (folder === path || folder.startsWith(path + "/")) setFolder("")
          }}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          notes={sortNotes(active, { field: "updated", dir: "desc", pinnedFirst: true })}
          recentIds={recentIds}
          commands={([
            { id: "new", label: "Новая заметка", hint: "N", run: create },
            { id: "daily", label: "Заметка дня (Сегодня)", hint: "Дневник", run: openDaily },
            { id: "go-inbox", label: "Входящие (без раздела)", hint: "Раздел", run: () => { go("cards"); setFolder("__inbox__") } },
            { id: "go-notes", label: "Все заметки", hint: "Раздел", run: () => go("cards") },
            { id: "go-tasks", label: "Задачи", hint: "Раздел", run: () => go("tasks") },
            { id: "go-graph", label: "Граф знаний", hint: "Раздел", run: () => go("graph") },
            { id: "go-settings", label: "Настройки", hint: "Раздел", run: () => go("settings") },
            {
              id: "toggle-layout",
              label:
                notesLayout === "split"
                  ? "Режим: Плотные карточки (Keep)"
                  : "Режим: Две панели (Obsidian)",
              hint: "Вид",
              run: () => setNotesLayout(v => (v === "split" ? "grid" : "split"))
            },
            {
              id: "theme-ember",
              label: "Тема: Graphite (тёмная)",
              hint: "Оформление",
              run: () => setTheme("ember")
            },
            {
              id: "theme-paper",
              label: "Тема: Paper (светлая)",
              hint: "Оформление",
              run: () => setTheme("paper")
            },
            {
              id: "theme-oled",
              label: "Тема: OLED (чёрная)",
              hint: "Оформление",
              run: () => setTheme("oled")
            }
          ] satisfies PaletteCommand[])}
          onOpenNote={openNote}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {editor && !useSplitPane && (
        <Editor
          key={editor.id}
          session={session}
          allTags={allTagNames}
          allFolders={folders}
          note={editor}
          exists={notesById.has(editor.id)}
          close={closeEditor}
          save={putNow}
          notes={vault.notes}
          onOpenNote={openNote}
          onCreateNote={createTitled}
          saveWithRename={renameNow}
          onDeleteForever={deleteForever}
          canBack={navHistory.index > 0}
          canForward={navHistory.index >= 0 && navHistory.index < navHistory.ids.length - 1}
          onBack={goBack}
          onForward={goForward}
          onDraftTitle={(id, title) =>
            setTabTitles(prev =>
              prev[id] === title ? prev : { ...prev, [id]: title })}
        />
      )}
    </div>
  )
}
