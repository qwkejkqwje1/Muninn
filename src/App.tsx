import {
  useState,
  useEffect,
  useRef,
  useMemo,
  useDeferredValue
} from "react"

import {
  Home,
  LayoutGrid,
  LayoutList,
  MessageSquare,
  ListChecks,
  Star,
  Archive,
  Trash2,
  Settings,
  LockKeyhole,
  Plus,
  Search,
  Pin,
  RotateCcw,
  Folder,
  Menu,
  X,
  ShieldCheck,
  Download,
  Link2,
  ImagePlus,
  ClipboardPaste,
  Waypoints,
  CalendarDays,
  LayoutTemplate,
  Check,
  CheckSquare,
  ChevronDown,
  Clock,
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Image as ImageIcon,
  Pencil,
  Repeat,
  Kanban,
  Calendar,
  Palette,
  Command,
  KeyRound,
  SlidersHorizontal
} from "lucide-react"

import CommandPalette, { type PaletteCommand } from "./components/CommandPalette"
import TasksBoard, { TaskInlineEditor } from "./components/TasksBoard"
import ApiAccessPanel from "./components/ApiAccessPanel"

import {
  sortNotes,
  formatNoteDateTime,
  noteExcerpt,
  noteTaskProgress,
  type SortField,
  type SortDir,
  type ViewMode
} from "./core/note-display"

import Unlock from "./components/Unlock"
import Editor from "./components/Editor"
import { Graph } from "./components/Graph"
import {
  DAILY_FOLDER,
  TEMPLATES_FOLDER,
  dailyName,
  dailyTemplate,
  fillTemplate,
  findDaily,
  isTemplate,
  templateNotes
} from "./core/templates"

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

import {
  type Session,
  type Envelope,
  encryptVault,
  rekeyEnvelope,
  base64,
  MAX_DATA_BYTES
} from "./core/crypto"

import {
  loadHeader,
  loadRemoteState,
  notePayloadHash,
  openV2WithKey,
  persistV2,
  updateHeaderV2,
  type RemoteState
} from "./core/vault-v2"
import CloudIndicator, {
  type SyncInfo
} from "./components/CloudIndicator"
import Conflicts from "./components/Conflicts"
import DevicesPanel from "./components/DevicesPanel"
import {
  mergeNotes,
  resolveConflicts,
  type ConflictChoices,
  type MergeResult
} from "./core/merge"
import {
  clearPending,
  loadPending,
  savePending
} from "./core/queue"
import {
  deviceIdentity,
  markDeviceRegistered,
  shouldRegisterDevice
} from "./core/devices"
import {
  formatRepeatLabel,
  groupTasks,
  markTasks,
  stripTaskMarkers,
  toggleTask as toggleTaskBody,
  updateTask as updateTaskBody,
  type TaskPatch
} from "./core/tasks"
import { StorageMeter } from "./components/StorageMeter"
import BackendsPanel from "./components/BackendsPanel"
import ImportPanel from "./components/ImportPanel"
import { formatBytes, base64PayloadBytes } from "./core/storage-usage"
import {
  CloudError,
  ackInbox,
  deleteDevice,
  fetchInbox,
  getStorageStats,
  getHead2,
  listDevices,
  listObjects,
  cleanupObjects,
  registerDevice,
  type CloudStorageStats
} from "./core/cloud-client"
import Gallery, { Thumb } from "./components/Gallery"
import RavenLogo from "./components/RavenLogo"
import { hydrateVault } from "./core/attachment-cache"
import { createThumbnailSafe } from "./core/thumbnails"
import { findOrphans } from "./core/orphans"
import { clearTrust, loadTrust, rememberDevice } from "./core/trust"
import { buildCapture, formatDate } from "./core/quick-parse"
import { installImagePaste } from "./core/paste"
import { imageMarkdown } from "./core/editor/inline-images"
import { allFolderPaths } from "./core/organization/folder-ops"
import { deviceIdentity as thisDevice } from "./core/devices"
import { processImage } from "./core/image-processing"
import { FolderTree } from "./components/organization/FolderTree"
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

    loadHeader()
      .then(async header => {
        setExisting(header)
        if (!header) return

        const trust = await loadTrust()
        if (!trust || trust.vaultId !== header.vaultId) return

        try {
          setSession(await openV2WithKey(header, trust.key))
          setTrusted(true)
        } catch (failure) {
          // Ключ не подошёл (хранилище заменено) или доступ отозван:
          // доверие снимается, дальше обычный вход с паролем.
          if (
            failure instanceof DOMException ||
            (failure instanceof CloudError &&
              (failure.status === 401 || failure.status === 403))
          ) {
            await clearTrust()
          }
        }
      })
      .catch(() => {
        setFatal(
          "Не удалось загрузить облачное хранилище. " +
          "Проверьте интернет и обновите страницу."
        )
      })
      .finally(() => setLoading(false))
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
            void rememberDevice(opened).then(setTrusted)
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

  const writing = useRef(false)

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
  const [foldersOpen, setFoldersOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(true)
  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query)
  const [folder, setFolder] = useState("")
  const [quick, setQuick] = useState("")
  const [editor, setEditor] = useState<Note | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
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
    useState<{ text: string; note?: Note } | null>(null)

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
  const [showDoneTasks, setShowDoneTasks] = useState(false)
  const [visibleCount, setVisibleCount] = useState(60)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [colorFilter, setColorFilter] = useState<Note["color"] | "">("")
  const [onlyWithImages, setOnlyWithImages] = useState(false)
  const [onlyWithTasks, setOnlyWithTasks] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [quickExpanded, setQuickExpanded] = useState(false)
  const [colorMenuId, setColorMenuId] = useState<string | null>(null)
  const activeFilterCount =
    (colorFilter ? 1 : 0) +
    (onlyWithImages ? 1 : 0) +
    (onlyWithTasks ? 1 : 0)

  // Смена мастер-пароля и перевыпуск recovery-ключа в настройках
  const [showRekey, setShowRekey] = useState(false)
  const [oldPass, setOldPass] = useState("")
  const [newPass, setNewPass] = useState("")
  const [newPass2, setNewPass2] = useState("")
  const [rotateRec, setRotateRec] = useState(false)
  const [rekeyBusy, setRekeyBusy] = useState(false)
  const [rekeyMsg, setRekeyMsg] = useState("")
  const [freshRecovery, setFreshRecovery] = useState("")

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
    setVisibleCount(60)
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

  const active = useMemo(
    () => vault.notes.filter(n => !n.archived && !n.deleted),
    [vault.notes]
  )

  const notesById = useMemo(
    () => new Map(vault.notes.map(n => [n.id, n])),
    [vault.notes]
  )

  const folders = useMemo(
    () => allFolderPaths({ notes: active, folders: vault.folders }),
    [active, vault.folders]
  )

  const folderTree = useMemo(
    () => buildFullTree({ notes: active, folders: vault.folders }),
    [active, vault.folders]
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

  const tasks = useMemo(
    () => active.flatMap(tasksFromNote),
    [active]
  )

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

  useEffect(() => {
    getStorageStats().then(setCloudStats).catch(() => {})
  }, [session.envelope.revision])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem("muninn.theme", theme)
  }, [theme])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        e.code === "KeyK" &&
        !editor
      ) {
        e.preventDefault()
        setPaletteOpen(open => !open)
      }
    }

    window.addEventListener("keydown", key)

    return () => window.removeEventListener("keydown", key)
  }, [editor])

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

    for (const note of localVault.notes) {
      const before = base.noteObjects[note.id]
      if (!before || before.hash !== await notePayloadHash(note)) {
        changed++
      }
    }

    for (const id of Object.keys(base.noteObjects)) {
      if (!localIds.has(id)) changed++
    }

    return changed
  }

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

  async function syncSucceeded(next: Session) {
    setLocalSession(next)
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
    await clearPending(next.vault.id).catch(() => {})
    registerThisDevice()
  }

  // Одна попытка синхронизации локального состояния. Повторный 409
  // во время слияния обрабатывается новым витком слияния, выборы
  // владельца сохраняются по подписи пары версий.
  async function attemptSync(
    localVault: Vault,
    choices: ConflictChoices = {}
  ): Promise<void> {
    let vaultToSave = localVault
    let base = sessionRef.current

    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const next = await persistV2(
          { ...base, vault: vaultToSave },
          vaultToSave,
          deviceRef.current.id
        )
        await syncSucceeded(next)
        return
      } catch (error) {
        const status = error instanceof CloudError
          ? error.status
          : 0

        if (status === 409) {
          const remote = await loadRemoteState(base.key)
          const localHashes: Record<string, string> = {}

          for (const note of vaultToSave.notes) {
            localHashes[note.id] = await notePayloadHash(note)
          }

          const result = mergeNotes(
            base.v2?.noteObjects ?? {},
            vaultToSave.notes,
            localHashes,
            remote.vault.notes,
            remote.remoteHashes
          )

          if (!result.conflicts.length) {
            // Независимые правки: молчаливое слияние поверх
            // удалённой generation.
            vaultToSave = {
              ...vaultToSave,
              notes: result.merged,
              folders: mergeFolderMeta(
                vaultToSave.folders, remote.vault.folders)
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

          setLocalSession({ ...base, vault: vaultToSave })
          setConflict({ result, remote, choices: keptChoices })
          setShowConflicts(true)
          setSyncInfo({ kind: "conflict" })
          await queueSnapshot(vaultToSave).catch(() => {})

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
          setLocalSession({ ...base, vault: vaultToSave })
          await queueSnapshot(vaultToSave).catch(() => {})
          setSyncInfo({ kind: "error" })
          throw error
        }

        // Сеть или серверная ошибка: офлайн-очередь.
        setLocalSession({ ...base, vault: vaultToSave })
        const changed = await queueSnapshot(vaultToSave)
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
    setLocalSession({ ...base, vault: vaultToSave })
    const changed = await queueSnapshot(vaultToSave).catch(() => undefined)
    setSyncInfo({ kind: "pending", changed })
  }

  async function withWriting(action: () => Promise<void>) {
    if (writing.current) {
      throw new Error("Дождитесь окончания сохранения.")
    }

    writing.current = true
    setBusy(true)
    setError("")

    try {
      await action()
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  async function change(
    transform: (v: Vault) => Vault
  ) {
    await withWriting(async () => {
      const before = sessionRef.current
      const transformed = transform(before.vault)

      // Миграция маркеров задач только у новых и изменённых
      // заметок: неизменённые не должны шуметь в синхронизации.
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

      awaitingOfferRef.current = false
      setPendingOffer(0)
      setLocalSession({ ...before, vault: nextVault })
      await attemptSync(nextVault, conflictRef.current?.choices)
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
        awaitingOfferRef.current = true
        setPendingOffer(snapshot.changed)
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
      })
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
      const folderPaths = allFolderPaths({
        notes: sessionRef.current.vault.notes,
        folders: sessionRef.current.vault.folders
      })

      for (const item of items) {
        const raw = item.body || item.title
        const capture = buildCapture(
          item.mode,
          raw,
          new Date(item.createdAt || Date.now()),
          folderPaths
        )
        const n = newNote(capture?.body ?? item.body)
        n.title = item.title || capture?.title || ""
        n.folder = item.folder || capture?.folder || "Входящие"
        n.tags = [...new Set([...item.tags])]
        if (item.createdAt > 0) {
          n.created = item.createdAt
          n.updated = item.createdAt
        }
        addedNotes.push(n)
      }

      await change(v => ({
        ...v,
        notes: [...addedNotes.reverse(), ...v.notes]
      }))
      await ackInbox(items.map(i => i.id)).catch(() => {})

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

    const retry = () => {
      if (!awaitingOfferRef.current) void retryPending()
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

  // Переименование заметки вместе с обновлением [[ссылок]] в
  // других заметках — одним change(), чтобы синхронизация
  // Huginn видела одно атомарное изменение.
  async function saveWithRename(
    n: Note,
    renamed: { id: string; body: string }[]
  ) {
    const bodies = new Map(renamed.map(item => [item.id, item.body]))
    await change(v => ({
      ...v,
      notes: v.notes.map(x => {
        if (x.id === n.id) return n
        const body = bodies.get(x.id)
        return body === undefined
          ? x
          : { ...x, body, updated: Date.now() }
      })
    }))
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
    const n = notesById.get(noteId)

    if (!n) return

    patch(n, { body: toggleTaskBody(n, taskId, todayStr) })
  }

  function editTask(noteId: string, taskId: string, update: TaskPatch) {
    const n = notesById.get(noteId)
    if (!n) return
    patch(n, { body: updateTaskBody(n, taskId, update) })
    setEditingTaskId(null)
  }

  async function handleRekey(e: React.FormEvent) {
    e.preventDefault()
    setRekeyMsg("")
    setFreshRecovery("")
    if (newPass.length < 12) {
      setRekeyMsg("Новый пароль должен быть не короче 12 символов.")
      return
    }
    if (newPass !== newPass2) {
      setRekeyMsg("Новые пароли не совпадают.")
      return
    }
    setRekeyBusy(true)
    try {
      const current = sessionRef.current
      const { envelope: nextEnvelope, recovery } = await rekeyEnvelope(
        current.envelope,
        oldPass,
        newPass,
        rotateRec
      )
      await updateHeaderV2(nextEnvelope)
      setLocalSession({ ...current, envelope: nextEnvelope })
      setOldPass("")
      setNewPass("")
      setNewPass2("")
      setRotateRec(false)
      setRekeyMsg("Мастер-пароль обновлён в облаке.")
      if (recovery) setFreshRecovery(recovery)
    } catch (err) {
      setRekeyMsg(
        err instanceof Error ? err.message : "Не удалось сменить мастер-пароль."
      )
    } finally {
      setRekeyBusy(false)
    }
  }

  async function addQuick(mode: "note" | "task" | "checklist" = "note") {
    if (!quick.trim() || busy) return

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
    n.folder = capture.folder || folder || "Входящие"

    await put(n)
    setQuick("")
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

    setEditor(n)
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
      setEditor(existing)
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
    setEditor(n)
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
    setEditor(n)
  }

  // Новая заметка по несуществующей [[ссылке]]: заголовок уже
  // задан, сохранение — обычным автосейвом редактора.
  function createTitled(title: string) {
    const n = newNote()
    n.title = title
    n.folder = folder || "Входящие"
    setEditor(n)
  }

  const lower = deferredQuery.trim().toLowerCase()

  const selection = useMemo(() => {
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
        page === "links" &&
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

      if (folder && !belongsToFolder(n.folder || "Входящие", folder)) {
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

      if (!lower) return true

      return [
        n.title,
        n.body,
        n.folder,
        ...n.tags.map(t => "#" + t)
      ].join(" ").toLowerCase().includes(lower)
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
    lower,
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

  const linkCount = useMemo(
    () =>
      new Set(
        active.flatMap(n =>
          [...n.body.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)].map(m =>
            m[0].replace(/[.,;:!?]+$/, "")
          )
        )
      ).size,
    [active]
  )

  const currentTitle = folder ||
    navigation.find(n => n.id === page)?.name

  async function collectGarbage() {
    const current = sessionRef.current
    if (!current.v2?.manifestId) {
      setError("Нет активного облачного манифеста.")
      return
    }

    setBusy(true)
    setError("")
    setCleanupMessage("")

    try {
      const { objects } = await listObjects()
      const plan = findOrphans(current.v2, current.vault, objects)

      if (!plan.deleteIds.length) {
        setCleanupMessage("Мусора не найдено: все объекты живые.")
        return
      }

      if (!confirm(
        "Найдено осиротевших объектов: " + plan.deleteIds.length +
        " (" + formatBytes(plan.bytes) + "). Удалить их из облака? " +
        "Живые заметки, вложения и миниатюры не затрагиваются."
      )) {
        return
      }

      let deleted = 0
      let skipped = 0
      let freedBytes = 0

      for (let i = 0; i < plan.deleteIds.length; i += 500) {
        // Перед каждой пачкой сверяемся с облаком: если другое
        // устройство опубликовало новый манифест, отменяем всё.
        const head = await getHead2()
        if (
          head.manifestId !== current.v2.manifestId ||
          head.generation !== current.v2.generation
        ) {
          throw new Error(
            "Хранилище изменилось на другом устройстве. " +
            "Сборка мусора отменена, откройте хранилище заново."
          )
        }

        const result = await cleanupObjects(
          plan.deleteIds.slice(i, i + 500),
          current.v2.generation
        )
        deleted += result.deleted
        skipped += result.skipped
        freedBytes += result.freedBytes
      }

      setCleanupMessage(
        "Удалено объектов: " + deleted +
        ", освобождено " + formatBytes(freedBytes) +
        (skipped ? ", пропущено: " + skipped : "") + "."
      )
      getStorageStats().then(setCloudStats).catch(() => {})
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
      const fresh = await encryptVault(session, hydrated)
      backup(fresh.envelope)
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

  function renderCard(n: Note) {
    const createdLabel = formatNoteDateTime(n.created)
    const createdFull = formatNoteDateTime(n.created, new Date(), false)
    const updatedFull = formatNoteDateTime(n.updated, new Date(), false)
    const dateTooltip =
      n.updated > 0 && Math.abs(n.updated - n.created) >= 60_000
        ? `Создано: ${createdFull}\nИзменено: ${updatedFull}`
        : `Создано: ${createdFull}`

    const isList = viewMode === "list" && page !== "feed" && page !== "home"
    const excerpt = noteExcerpt(
      n.body,
      page === "feed" ? 1200 : isList ? 140 : 240
    )
    const taskStats = noteTaskProgress(n)
    const isSelected = bulk.selected.has(n.id)

    return (
      <article
        key={n.id}
        className={
          "card color-" + n.color +
          (isList ? " card-list" : "") +
          (selectMode && isSelected ? " card-selected" : "")
        }
      >
        {n.images[0] && (
          <button
            type="button"
            className="card-image-button"
            title="Открыть изображение"
            onClick={() => setGallery({
              images: n.images,
              index: 0
            })}
          >
            <Thumb image={n.images[0]} className="card-image" />
            {n.images.length > 1 && (
              <span className="card-image-count">
                <ImageIcon size={12} />
                {n.images.length}
              </span>
            )}
          </button>
        )}

        <button
          className="card-main"
          aria-pressed={selectMode ? isSelected : undefined}
          onClick={e => {
            if (!selectMode) setEditor(n)
            else if (e.shiftKey)
              bulk.selectRange(selection.map(x => x.id), n.id)
            else bulk.toggle(n.id)
          }}
        >
          <div className="card-head">
            {selectMode && (
              <span className={"select-check" + (isSelected ? " on" : "")}>
                {isSelected && <Check size={14} />}
              </span>
            )}
            <strong className="card-title">{noteTitle(n)}</strong>
            {n.pinned && (
              <Pin className="accent card-pin" size={14} />
            )}
          </div>

          {excerpt && (
            <div className="excerpt">{excerpt}</div>
          )}

          {(n.tags.length > 0 || taskStats.total > 0) && (
            <div className="card-pills">
              {taskStats.total > 0 && (
                <span
                  className={
                    "card-task-pill" +
                    (taskStats.done === taskStats.total ? " done" : "")
                  }
                >
                  <ListChecks size={12} />
                  {taskStats.done}/{taskStats.total}
                </span>
              )}
              {n.tags.slice(0, isList ? 4 : 6).map(t => (
                <span key={t} className="tag-pill">#{t}</span>
              ))}
              {n.tags.length > (isList ? 4 : 6) && (
                <span className="tag-pill muted">
                  +{n.tags.length - (isList ? 4 : 6)}
                </span>
              )}
            </div>
          )}

          <div className="card-meta" title={dateTooltip}>
            <span className="card-folder">{n.folder || "Входящие"}</span>
            <span className="card-date">
              <Clock size={12} />
              {createdLabel}
            </span>
          </div>
        </button>

        <div className="actions">
          {n.deleted ? (
            <>
              <button
                title="Восстановить"
                onClick={() => patch(n, { deleted: false })}
              >
                <RotateCcw size={16} />
                Вернуть
              </button>

              <button
                className="danger"
                onClick={() => {
                  if (confirm("Удалить безвозвратно?")) {
                    run(change(v => ({
                      ...v,
                      notes: v.notes.filter(
                        item => item.id !== n.id
                      )
                    })))
                  }
                }}
              >
                Удалить
              </button>
            </>
          ) : (
            <>
              <div className="card-color-wrap">
                <button
                  title="Цвет карточки"
                  aria-label="Цвет карточки"
                  onClick={() =>
                    setColorMenuId(id => (id === n.id ? null : n.id))
                  }
                >
                  <Palette size={15} />
                </button>
                {colorMenuId === n.id && (
                  <div className="color-picker-pop" role="menu">
                    {(
                      [
                        ["default", "Обычный"],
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
                        role="menuitem"
                        title={label}
                        aria-label={label}
                        className={
                          "color-dot-btn dot-" + c + (n.color === c ? " active" : "")
                        }
                        onClick={() => {
                          patch(n, { color: c })
                          setColorMenuId(null)
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>

              <button
                title={n.pinned ? "Открепить" : "Закрепить"}
                className={n.pinned ? "accent" : ""}
                onClick={() => patch(n, { pinned: !n.pinned })}
              >
                <Pin size={15} />
              </button>

              <button
                title={n.archived
                  ? "Вернуть из архива"
                  : "Архивировать"}
                onClick={() => patch(n, {
                  archived: !n.archived
                })}
              >
                {n.archived
                  ? <RotateCcw size={15} />
                  : <Archive size={15} />}
              </button>

              <button
                title="В корзину"
                onClick={() => patch(n, { deleted: true })}
              >
                <Trash2 size={15} />
              </button>
            </>
          )}
        </div>
      </article>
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
          onClick={() => setEditor(note)}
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
            disabled={busy}
            onClick={() => setEditingTaskId(task.id)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="task-note-link"
            title={"Открыть заметку: " + noteTitle(note)}
            onClick={() => setEditor(note)}
          >
            {noteTitle(note)}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="app">
      {drawer && (
        <div
          className="backdrop"
          onClick={() => setDrawer(false)}
        />
      )}

      <aside className={drawer ? "open" : ""}>
        <div className="brand">
          <RavenLogo size={44} />
          <strong>Muninn</strong>
        </div>

        <button className="primary full" onClick={create}>
          <Plus size={18} />
          Новая заметка
        </button>

        <div className="sidebar-quick-actions">
          <button onClick={openDaily} title="Открыть заметку дня">
            <CalendarDays size={15} />
            Сегодня
          </button>
          <button
            onClick={() => setTemplateMenu(!templateMenu)}
            title="Создать заметку из шаблона"
          >
            <LayoutTemplate size={15} />
            Шаблон
          </button>
        </div>

        {templateMenu && (
          <nav className="template-menu">
            {templateNotes(vault.notes).map(template => (
              <button
                key={template.id}
                onClick={() => createFromTemplate(template)}
              >
                {noteTitle(template)}
              </button>
            ))}
            {!templateNotes(vault.notes).length && (
              <small className="muted">
                Шаблонов пока нет. Создайте заметку в папке
                «Шаблоны» — она появится здесь. Плейсхолдеры:
                {" {{date}} {{time}} {{title}}"}
              </small>
            )}
          </nav>
        )}

        <nav>
          {mainNavigation.map(item => {
            const Icon = item.icon

            return (
              <button
                key={item.id}
                className={
                  page === item.id && !folder
                    ? "nav-active"
                    : ""
                }
                onClick={() => go(item.id)}
              >
                <Icon size={18} />
                {item.name}

                {item.id === "tasks" && (
                  <span className="badge">
                    {openTasks.length}
                  </span>
                )}
                {item.id === "cards" && (
                  <span className="badge">{active.length}</span>
                )}
                {item.id === "favorites" && (
                  <span className="badge">
                    {pinnedCount}
                  </span>
                )}
                {item.id === "links" && (
                  <span className="badge">{linkCount}</span>
                )}
              </button>
            )
          })}
        </nav>

        <div className="section-label">
          <button
            className="section-toggle"
            aria-label={foldersOpen ? "Свернуть папки" : "Развернуть папки"}
            onClick={() => setFoldersOpen(!foldersOpen)}
          >
            <span>Папки</span>
            <ChevronDown
              size={14}
              style={{ transform: foldersOpen ? "" : "rotate(-90deg)" }}
            />
          </button>
          <button
            aria-label="Создать папку"
            title="Создать папку"
            disabled={busy}
            onClick={() => setFolderDialog({ mode: "create", node: null })}
          >
            <Plus size={18} />
          </button>
        </div>
        {foldersOpen && (
          <FolderTree
            nodes={folderTree}
            selected={folder || null}
            onSelect={f => { go("cards"); setFolder(f) }}
            onAction={(action, node) =>
              setFolderDialog({ mode: action, node } as FolderDialogState)}
          />
        )}

        {tagStats.length > 0 && (
          <>
            <div className="section-label">
              <button
                className="section-toggle"
                aria-label={tagsOpen ? "Свернуть теги" : "Развернуть теги"}
                onClick={() => setTagsOpen(!tagsOpen)}
              >
                <span>Теги ({tagStats.length})</span>
                <ChevronDown
                  size={14}
                  style={{ transform: tagsOpen ? "" : "rotate(-90deg)" }}
                />
              </button>
            </div>
            {tagsOpen && (
              <div className="sidebar-tags">
                {tagStats.slice(0, 24).map(t => (
                  <button
                    key={t.name}
                    className={
                      "sidebar-tag-chip" +
                      (query.trim().toLowerCase() === "#" + t.name.toLowerCase()
                        ? " active"
                        : "")
                    }
                    onClick={() => {
                      go("cards")
                      setQuery("#" + t.name)
                    }}
                  >
                    #{t.name} <span>{t.count}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        <nav className="sidebar-bottom-nav">
          {bottomNavigation.map(item => {
            const Icon = item.icon
            return (
              <button
                key={item.id}
                className={page === item.id && !folder ? "nav-active" : ""}
                onClick={() => go(item.id)}
              >
                <Icon size={18} />
                {item.name}
              </button>
            )
          })}
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-cloud-bar"
            title="Управление облачным хранилищем"
            onClick={() => { setPage("settings"); setDrawer(false) }}
          >
            <div className="sidebar-cloud-row">
              <span>Облако ({(cloudStats?.provider ?? "kv").toUpperCase()})</span>
              <span>
                {formatBytes(cloudStats?.accountedBytes ?? size)} /{" "}
                {formatBytes(cloudStats?.appBudgetBytes ?? 800_000_000)}
              </span>
            </div>
            <div className="sidebar-cloud-track">
              <div
                className="sidebar-cloud-fill"
                style={{
                  width:
                    Math.min(
                      100,
                      Math.max(
                        2,
                        ((cloudStats?.accountedBytes ?? size) /
                          (cloudStats?.appBudgetBytes ?? 800_000_000)) * 100
                      )
                    ) + "%"
                }}
              />
            </div>
          </button>

          <CloudIndicator sync={syncInfo} />

          <button
            className="sidebar-lock-btn"
            disabled={busy}
            onClick={() => void lock()}
          >
            <LockKeyhole size={16} />
            {trusted ? "Выйти" : "Заблокировать"}
          </button>
        </div>
      </aside>

      <main className="workspace">
        <header>
          <button
            className="mobile"
            onClick={() => setDrawer(true)}
          >
            <Menu size={21} />
          </button>

          <div className="search">
            <Search size={17} />

            <input
              ref={searchRef}
              value={query}
              spellCheck={false}
              autoComplete="off"
              placeholder="Поиск по заметкам…"
              onChange={e => {
                if (
                  page === "home" ||
                  page === "settings" ||
                  page === "tasks" ||
                  page === "graph"
                ) {
                  setPage("cards")
                }

                setQuery(e.target.value)
              }}
            />

            {query ? (
              <button onClick={() => setQuery("")} aria-label="Очистить поиск">
                <X size={15} />
              </button>
            ) : (
              <button
                type="button"
                className="palette-trigger"
                title="Открыть командную палитру (Ctrl+K)"
                onClick={() => setPaletteOpen(true)}
              >
                <Command size={13} />
                <kbd>Ctrl K</kbd>
              </button>
            )}
          </div>

          <div className="header-status">
            <CloudIndicator sync={syncInfo} />
            <button
              className="primary desktop header-new-btn"
              onClick={create}
            >
              <Plus size={17} />
              Заметка
            </button>
          </div>
        </header>

        <div className="content">
          <div className="page-head">
            <div className="page-head-title">
              <h1>{currentTitle}</h1>
              {["cards", "favorites", "archive", "trash", "feed"].includes(page) && (
                <span className="page-count">{selection.length}</span>
              )}
              {page === "tasks" && (
                <span className="page-count">{openTasks.length}</span>
              )}
            </div>

            <div className="page-head-controls">
              {page === "tasks" && (
                <div className="view-toggle" role="group" aria-label="Вид задач">
                  <button
                    type="button"
                    className={tasksView === "list" ? "active" : ""}
                    title="Список"
                    onClick={() => setTasksView("list")}
                  >
                    <LayoutList size={16} />
                    <span>Список</span>
                  </button>
                  <button
                    type="button"
                    className={tasksView === "kanban" ? "active" : ""}
                    title="Kanban-доска"
                    onClick={() => setTasksView("kanban")}
                  >
                    <Kanban size={16} />
                    <span>Kanban</span>
                  </button>
                  <button
                    type="button"
                    className={tasksView === "calendar" ? "active" : ""}
                    title="Календарь"
                    onClick={() => setTasksView("calendar")}
                  >
                    <Calendar size={16} />
                    <span>Календарь</span>
                  </button>
                </div>
              )}

              {["home", "cards", "favorites", "archive", "trash", "feed"]
                .includes(page) && (
                <>
                  <div className="sort-control" role="group" aria-label="Сортировка">
                    <select
                      aria-label="Поле сортировки"
                      value={page === "feed" ? "created" : sortField}
                      disabled={page === "feed"}
                      onChange={e => setSortField(e.target.value as SortField)}
                    >
                      <option value="created">По дате создания</option>
                      <option value="updated">По дате изменения</option>
                      <option value="title">По названию</option>
                    </select>
                    <button
                      type="button"
                      title={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                      aria-label={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                      onClick={() => setSortDir(d => d === "desc" ? "asc" : "desc")}
                    >
                      {sortDir === "desc"
                        ? <ArrowDownWideNarrow size={17} />
                        : <ArrowUpNarrowWide size={17} />}
                    </button>
                  </div>

                  {["cards", "favorites", "archive", "trash"].includes(page) && (
                    <div className="view-toggle" role="group" aria-label="Вид списка">
                      <button
                        type="button"
                        className={viewMode === "grid" ? "active" : ""}
                        title="Сетка карточек"
                        aria-label="Сетка карточек"
                        onClick={() => setViewMode("grid")}
                      >
                        <LayoutGrid size={16} />
                      </button>
                      <button
                        type="button"
                        className={viewMode === "list" ? "active" : ""}
                        title="Компактный список"
                        aria-label="Компактный список"
                        onClick={() => setViewMode("list")}
                      >
                        <LayoutList size={16} />
                      </button>
                    </div>
                  )}

                  {["cards", "favorites", "archive", "feed"].includes(page) && (
                    <button
                      type="button"
                      className={
                        "select-toggle" +
                        (filtersOpen || activeFilterCount > 0 ? " nav-active" : "")
                      }
                      aria-expanded={filtersOpen}
                      onClick={() => setFiltersOpen(v => !v)}
                    >
                      <SlidersHorizontal size={15} />
                      Фильтры
                      {activeFilterCount > 0 && (
                        <span className="filter-count-dot">{activeFilterCount}</span>
                      )}
                    </button>
                  )}

                  <button
                    className={"select-toggle" + (selectMode ? " nav-active" : "")}
                    aria-pressed={selectMode}
                    onClick={() => {
                      if (selectMode) bulk.clear()
                      setSelectMode(!selectMode)
                    }}
                  >
                    <CheckSquare size={15} />
                    {selectMode ? "Готово" : "Выбрать"}
                  </button>
                </>
              )}
            </div>
          </div>

          {["cards", "favorites", "archive", "feed"].includes(page) &&
            (filtersOpen || activeFilterCount > 0) && (
            <div className="quick-filters-bar">
              <div className="color-filter-dots" role="group" aria-label="Фильтр по цвету">
                <button
                  type="button"
                  className={"filter-pill" + (!colorFilter ? " active" : "")}
                  onClick={() => setColorFilter("")}
                >
                  Все цвета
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
                    className={
                      "color-dot-btn dot-" + c + (colorFilter === c ? " active" : "")
                    }
                    onClick={() => setColorFilter(cur => (cur === c ? "" : c))}
                  />
                ))}
              </div>
              <button
                type="button"
                className={"filter-pill" + (onlyWithImages ? " active" : "")}
                onClick={() => setOnlyWithImages(v => !v)}
              >
                <ImageIcon size={13} />
                С фото
              </button>
              <button
                type="button"
                className={"filter-pill" + (onlyWithTasks ? " active" : "")}
                onClick={() => setOnlyWithTasks(v => !v)}
              >
                <ListChecks size={13} />
                С задачами
              </button>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  className="filter-reset-btn"
                  onClick={() => {
                    setColorFilter("")
                    setOnlyWithImages(false)
                    setOnlyWithTasks(false)
                  }}
                >
                  Сбросить
                </button>
              )}
            </div>
          )}

          {(folder || query.trim()) && page !== "settings" && (
            <div className="active-filters">
              {folder && (
                <span className="filter-chip">
                  <Folder size={13} />
                  {folder}
                  <button
                    type="button"
                    aria-label="Сбросить папку"
                    onClick={() => setFolder("")}
                  >
                    <X size={13} />
                  </button>
                </span>
              )}
              {query.trim() && (
                <span className="filter-chip">
                  <Search size={13} />
                  {query.trim()}
                  <button
                    type="button"
                    aria-label="Сбросить поиск"
                    onClick={() => setQuery("")}
                  >
                    <X size={13} />
                  </button>
                </span>
              )}
            </div>
          )}

          {selectMode && (
            <div className="bulk-bar" role="toolbar"
              aria-label="Массовые действия">
              <strong>Выбрано: {bulk.count}</strong>

              <button
                disabled={busy || !selection.length}
                onClick={() =>
                  bulk.selectAll(selection.map(n => n.id))}
              >
                Все видимые
              </button>

              <button
                disabled={busy || !bulk.count}
                onClick={bulk.clear}
              >
                Сброс
              </button>

              <span className="bulk-sep" />

              {page === "trash" ? (
                <>
                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ deleted: false }))}
                  >
                    <RotateCcw size={16} /> Вернуть
                  </button>

                  <button
                    className="danger"
                    disabled={busy || !bulk.count}
                    onClick={bulkDeleteForever}
                  >
                    <Trash2 size={16} /> Удалить навсегда
                  </button>
                </>
              ) : page === "archive" ? (
                <>
                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ archived: false }))}
                  >
                    <RotateCcw size={16} /> Из архива
                  </button>

                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ deleted: true }))}
                  >
                    <Trash2 size={16} /> В корзину
                  </button>
                </>
              ) : (
                <>
                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ pinned: true }))}
                  >
                    <Pin size={16} /> Закрепить
                  </button>

                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ pinned: false }))}
                  >
                    Открепить
                  </button>

                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ archived: true }))}
                  >
                    <Archive size={16} /> В архив
                  </button>

                  <button
                    disabled={busy || !bulk.count}
                    onClick={() =>
                      bulkApply(() => ({ deleted: true }))}
                  >
                    <Trash2 size={16} /> В корзину
                  </button>
                </>
              )}

              {page !== "trash" && (
                <>
                  <span className="bulk-sep" />

                  <label className="bulk-field">
                    Цвет
                    <select
                      disabled={busy || !bulk.count}
                      value=""
                      onChange={e => {
                        if (e.target.value) {
                          bulkApply(() => ({
                            color: e.target.value as Note["color"]
                          }))
                        }
                      }}
                    >
                      <option value="">—</option>
                      <option value="default">Обычный</option>
                      <option value="violet">Фиолетовый</option>
                      <option value="blue">Синий</option>
                      <option value="green">Зелёный</option>
                      <option value="amber">Янтарный</option>
                      <option value="rose">Розовый</option>
                    </select>
                  </label>

                  <label className="bulk-field">
                    Папка
                    <select
                      disabled={busy || !bulk.count}
                      value=""
                      onChange={e => {
                        if (e.target.value) {
                          bulkApply(() => ({
                            folder: e.target.value
                          }))
                        }
                      }}
                    >
                      <option value="">—</option>
                      {[...new Set(["Входящие", ...folders])]
                        .map(f => (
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
                      onKeyDown={e => {
                        if (e.key === "Enter") bulkAddTag()
                      }}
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

              <small className="muted">
                Shift+клик — диапазон
              </small>
            </div>
          )}




          {error && (
            <div className="error">
              {error}
              <button onClick={() => setError("")}>×</button>
            </div>
          )}

          {pendingOffer > 0 && (
            <div className="sync-banner">
              <span>
                Есть неотправленные изменения с прошлого запуска
                {pendingOffer ? ": " + pendingOffer : ""}.
                Они хранятся зашифрованными на этом устройстве.
              </span>
              <button
                className="primary"
                disabled={busy}
                onClick={() => void retryPending()}
              >
                Отправить
              </button>
            </div>
          )}

          {conflict && !showConflicts && (
            <div className="sync-banner">
              <span>
                Конфликт синхронизации: заметок{" "}
                {conflict.result.conflicts.length}. Локальные
                изменения сохранены и не потеряются.
              </span>
              <button
                className="primary"
                disabled={busy}
                onClick={() => setShowConflicts(true)}
              >
                Решить
              </button>
            </div>
          )}

          {["home", "feed", "tasks"].includes(page) && (
            <div
              className={
                "quick" +
                (quickExpanded || quick.trim() ? " is-expanded" : " is-compact")
              }
            >
              <div className="quick-input-row">
                <textarea
                  disabled={busy}
                  rows={quickExpanded || quick.trim() ? 3 : 1}
                  value={quick}
                  spellCheck={false}
                  maxLength={100000}
                  placeholder={
                    page === "tasks"
                      ? "Новая задача… например: Позвонить врачу завтра !!"
                      : "Записать мысль, ссылку или задачу… (#тег @Папка)"
                  }
                  onFocus={() => setQuickExpanded(true)}
                  onChange={e => setQuick(e.target.value)}
                  onKeyDown={e => {
                    if (e.ctrlKey && e.key === "Enter") {
                      e.preventDefault()
                      run(addQuick(page === "tasks" ? "task" : "note"))
                    }
                    if (e.key === "Escape" && !quick.trim()) {
                      setQuickExpanded(false)
                      ;(e.target as HTMLTextAreaElement).blur()
                    }
                  }}
                />
                {!(quickExpanded || quick.trim()) && (
                  <div className="quick-inline-icons">
                    <label className="file-button" title="Добавить фото">
                      <ImagePlus size={17} />
                      <input
                        type="file"
                        hidden
                        multiple
                        disabled={busy}
                        accept="image/png,image/jpeg,image/webp"
                        onChange={e => {
                          if (e.target.files?.length) {
                            run(addQuickImages(e.target.files))
                          }
                          e.target.value = ""
                        }}
                      />
                    </label>
                    {page === "home" && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={openDaily}
                        title="Заметка дня"
                      >
                        <CalendarDays size={17} />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {(quickExpanded || quick.trim()) && (
                <>
                  {page === "tasks" && (
                    <div className="quick-chips">
                      {[
                        ["Сегодня", "сегодня"],
                        ["Завтра", "завтра"],
                        ["+7 дн.", "через 7 дней"],
                        ["!", "!"],
                        ["!!", "!!"],
                        ["!!!", "!!!"],
                        ["🔁 день", "🔁 daily"],
                        ["🔁 нед.", "🔁 weekly"]
                      ].map(([label, token]) => (
                        <button
                          key={label}
                          type="button"
                          className="quick-chip"
                          disabled={busy}
                          onClick={() =>
                            setQuick(q => (q.trim() ? q.trimEnd() + " " + token : token + " "))
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="row wrap quick-actions-row">
                    <small className="muted">Ctrl + Enter</small>

                    <div className="spacer" />

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(pasteFromClipboard())}
                      title="Вставить картинку из буфера обмена (Ctrl+V)"
                    >
                      <ClipboardPaste size={16} />
                      Буфер
                    </button>

                    <label className="file-button">
                      <ImagePlus size={16} />
                      Фото

                      <input
                        type="file"
                        hidden
                        multiple
                        disabled={busy}
                        accept="image/png,image/jpeg,image/webp"
                        onChange={e => {
                          if (e.target.files?.length) {
                            run(addQuickImages(e.target.files))
                          }
                          e.target.value = ""
                        }}
                      />
                    </label>

                    <button
                      disabled={busy}
                      onClick={() => run(addQuick("task"))}
                    >
                      <ListChecks size={16} />
                      Задача
                    </button>

                    <button
                      disabled={busy}
                      onClick={() => run(addQuick("checklist"))}
                    >
                      Чеклист
                    </button>

                    {page !== "tasks" && (
                      <button
                        className="primary"
                        disabled={busy || !quick.trim()}
                        onClick={() => run(addQuick())}
                      >
                        Сохранить
                      </button>
                    )}

                    {!quick.trim() && (
                      <button
                        type="button"
                        onClick={() => setQuickExpanded(false)}
                        title="Свернуть"
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {page === "home" && (
            <>
              <section className="panel">
                <div className="row">
                  <h3>Задачи · {openTasks.length}</h3>

                  <div className="spacer" />

                  <button onClick={() => go("tasks")}>
                    Все задачи →
                  </button>
                </div>

                {openTasks.slice(0, 6).map(renderTask)}

                {!openTasks.length && (
                  <p className="muted">
                    Нет открытых задач
                  </p>
                )}
              </section>

              {pinnedSelection.length > 0 && (
                <>
                  <h3>Закреплённые · {pinnedSelection.length}</h3>

                  <div className="grid">
                    {pinnedSelection.map(renderCard)}
                  </div>
                </>
              )}

              <div className="row section-heading">
                <h3>Последние заметки</h3>
                <div className="spacer" />
                {selection.length > 9 && (
                  <button onClick={() => go("cards")}>
                    Все заметки ({selection.length}) →
                  </button>
                )}
              </div>

              <div className="grid">
                {selection
                  .filter(n => !n.pinned)
                  .slice(0, 9)
                  .map(renderCard)}
              </div>
            </>
          )}

          {page === "links" && (
            <section className="panel">
              {links.map(({ url, note }) => (
                <div className="link-row" key={url}>
                  <Link2 size={17} />

                  <div className="link-main">
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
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

                  <button onClick={() => setEditor(note)}>
                    {noteTitle(note)}
                  </button>
                </div>
              ))}

              {!links.length && (
                <p className="muted">
                  Ссылок пока нет. Добавьте URL в заметку —
                  он появится здесь.
                </p>
              )}
            </section>
          )}

          {page === "graph" && (
            <section className="panel graph-panel">
              <p className="muted">
                Узлы — заметки, рёбра — ссылки [[...]] между
                ними. Цвет по папке, размер по числу связей.
                Клик по узлу открывает заметку.
              </p>
              <Graph
                notes={vault.notes}
                templates={showTemplates}
                open={id => {
                  const target = vault.notes.find(
                    n => n.id === id
                  )
                  if (target) setEditor(target)
                }}
              />
            </section>
          )}

          {[
            "cards",
            "favorites",
            "archive",
            "trash",
            "feed"
          ].includes(page) && (
            <>
              <div
                className={
                  page === "feed"
                    ? "feed"
                    : viewMode === "list"
                      ? "notes-list"
                      : "grid"
                }
              >
                {selection.slice(0, visibleCount).map(renderCard)}

                {!selection.length && (
                  <p className="muted">
                    Здесь пока ничего нет
                  </p>
                )}
              </div>

              {selection.length > visibleCount && (
                <div className="load-more">
                  <button
                    className="outlined"
                    onClick={() => setVisibleCount(c => c + 60)}
                  >
                    Показать ещё (осталось {selection.length - visibleCount})
                  </button>
                </div>
              )}
            </>
          )}

          {page === "tasks" && tasksView !== "list" && (
            <section className="panel tasks-panel">
              <TasksBoard
                mode={tasksView}
                tasks={tasks}
                groups={taskGroups}
                doneTasks={doneTasks}
                notesById={notesById}
                todayStr={todayStr}
                busy={busy}
                onToggle={toggleTask}
                onUpdate={editTask}
                onOpenNote={setEditor}
              />
            </section>
          )}

          {page === "tasks" && tasksView === "list" && (
            <section className="panel tasks-panel">
              <div className="task-stats">
                <button
                  type="button"
                  className={"task-stat" + (taskFilter === "all" ? " active" : "")}
                  onClick={() => setTaskFilter("all")}
                >
                  <strong>{openTasks.length}</strong>
                  <span>Открытые</span>
                </button>
                <button
                  type="button"
                  className={
                    "task-stat" +
                    (taskFilter === "overdue" ? " active" : "") +
                    (taskGroups.overdue.length ? " danger" : "")
                  }
                  onClick={() => setTaskFilter("overdue")}
                >
                  <strong>{taskGroups.overdue.length}</strong>
                  <span>Просрочено</span>
                </button>
                <button
                  type="button"
                  className={"task-stat" + (taskFilter === "today" ? " active" : "")}
                  onClick={() => setTaskFilter("today")}
                >
                  <strong>{taskGroups.today.length}</strong>
                  <span>На сегодня</span>
                </button>
                <button
                  type="button"
                  className={"task-stat" + (taskFilter === "priority" ? " active" : "")}
                  onClick={() => setTaskFilter("priority")}
                >
                  <strong>{openTasks.filter(t => t.priority > 0).length}</strong>
                  <span>Важные</span>
                </button>
                <button
                  type="button"
                  className={"task-stat" + (taskFilter === "done" ? " active" : "")}
                  onClick={() => setTaskFilter("done")}
                >
                  <strong>{doneTasks.length}</strong>
                  <span>Выполнено</span>
                </button>
              </div>

              {taskFilter === "all" && (
                <>
                  {([
                    ["Просрочено", taskGroups.overdue],
                    ["Сегодня", taskGroups.today],
                    ["Ближайшие 7 дней", taskGroups.soon],
                    ["Позже", taskGroups.later],
                    ["Без срока", taskGroups.none]
                  ] as const).map(([label, list]) => list.length > 0 && (
                    <div key={label} className="task-group">
                      <h4>{label} · {list.length}</h4>
                      {list.map(renderTask)}
                    </div>
                  ))}

                  {!openTasks.length && (
                    <p className="muted">
                      Все задачи выполнены. Добавьте новую выше или через - [ ] в заметке.
                    </p>
                  )}

                  {doneTasks.length > 0 && (
                    <div className="task-done-section">
                      <button
                        type="button"
                        className="task-done-toggle"
                        onClick={() => setShowDoneTasks(!showDoneTasks)}
                      >
                        <ChevronDown
                          size={15}
                          style={{
                            transform: showDoneTasks ? "" : "rotate(-90deg)"
                          }}
                        />
                        Выполненные · {doneTasks.length}
                      </button>
                      {showDoneTasks && doneTasks.map(renderTask)}
                    </div>
                  )}
                </>
              )}

              {taskFilter === "overdue" && (
                taskGroups.overdue.length
                  ? taskGroups.overdue.map(renderTask)
                  : <p className="muted">Просроченных задач нет</p>
              )}

              {taskFilter === "today" && (
                taskGroups.today.length
                  ? taskGroups.today.map(renderTask)
                  : <p className="muted">На сегодня задач нет</p>
              )}

              {taskFilter === "priority" && (
                openTasks.filter(t => t.priority > 0).length
                  ? openTasks
                      .filter(t => t.priority > 0)
                      .sort((a, b) => b.priority - a.priority)
                      .map(renderTask)
                  : <p className="muted">Задач с приоритетом пока нет (!, !!, !!!)</p>
              )}

              {taskFilter === "done" && (
                doneTasks.length
                  ? doneTasks.map(renderTask)
                  : <p className="muted">Выполненных задач пока нет</p>
              )}
            </section>
          )}

          {page === "settings" && (
            <>
              <section className="panel">
                <h3>Оформление</h3>

                <label className="setting">
                  Тема

                  <select
                    value={theme}
                    onChange={e => setTheme(e.target.value)}
                  >
                    <option value="ember">Тёплая тёмная</option>
                    <option value="paper">Paper (светлая)</option>
                    <option value="oled">OLED Black</option>
                  </select>
                </label>

                <label className="setting">
                  Стартовая страница

                  <select
                    value={start}
                    onChange={e => {
                      const p = pageSchema.parse(e.target.value)

                      setStart(p)
                      localStorage.setItem("muninn.start", p)
                    }}
                  >
                    <option value="home">Главная</option>
                    <option value="cards">Карточки</option>
                    <option value="feed">Лента</option>
                    <option value="tasks">Задачи</option>
                  </select>
                </label>
              </section>

              <section className="panel">
                <h3>Редактор</h3>

                <label className="setting">
                  Номера строк

                  <input
                    type="checkbox"
                    checked={editorNumbers}
                    onChange={e => {
                      setEditorNumbers(e.target.checked)
                      localStorage.setItem(
                        "muninn.editorNumbers",
                        e.target.checked ? "1" : "0"
                      )
                    }}
                  />
                </label>

                <label className="setting">
                  Размер шрифта редактора

                  <select
                    value={editorFont}
                    onChange={e => {
                      setEditorFont(Number(e.target.value))
                      localStorage.setItem(
                        "muninn.editorFont",
                        e.target.value
                      )
                    }}
                  >
                    {[13, 15, 17, 19].map(size => (
                      <option key={size} value={size}>
                        {size} px
                      </option>
                    ))}
                  </select>
                </label>

                <p className="muted">
                  Live preview, сворачивание по заголовкам,
                  структура заметки, поиск Ctrl+F, ссылки
                  [[Заголовок]] с автодополнением и переходом
                  по Ctrl+клику.
                </p>
              </section>

              <section className="panel">
                <h3>Дневник и шаблоны</h3>

                <label className="setting">
                  Формат даты дневника

                  <select
                    value={dailyFormat}
                    onChange={e => {
                      setDailyFormat(e.target.value)
                      localStorage.setItem(
                        "muninn.dailyFormat",
                        e.target.value
                      )
                    }}
                  >
                    <option value="YYYY-MM-DD">
                      2026-12-19
                    </option>
                    <option value="DD.MM.YYYY">
                      19.12.2026
                    </option>
                    <option value="DD-MM-YYYY">
                      19-12-2026
                    </option>
                  </select>
                </label>

                <label className="setting">
                  Показывать шаблоны в поиске и графе

                  <input
                    type="checkbox"
                    checked={showTemplates}
                    onChange={e => {
                      setShowTemplates(e.target.checked)
                      localStorage.setItem(
                        "muninn.showTemplates",
                        e.target.checked ? "1" : "0"
                      )
                    }}
                  />
                </label>

                <p className="muted">
                  Кнопка «Сегодня» открывает заметку дня в папке
                  «Дневник». Шаблоны — заметки папки «Шаблоны»;
                  шаблон с заголовком «Дневник» используется для
                  заметки дня. Плейсхолдеры:
                  {" {{date}} {{time}} {{title}}"}.
                </p>
              </section>

              <section className="panel">
                <h3>Безопасность</h3>

                <label className="setting" hidden={trusted}>
                  Автоблокировка

                  <select
                    value={minutes}
                    onChange={e => {
                      setMinutes(Number(e.target.value))

                      localStorage.setItem(
                        "muninn.lock",
                        e.target.value
                      )
                    }}
                  >
                    {[1, 5, 15, 30, 60].map(m => (
                      <option key={m} value={m}>
                        {m} мин.
                      </option>
                    ))}
                  </select>
                </label>

                <p className="muted">
                  AES-256-GCM · PBKDF2-SHA256
                </p>

                {trusted && (
                  <p className="muted">
                    Это доверенное устройство: вход без пароля,
                    автоблокировка отключена. «Выйти» забывает
                    устройство и отзывает его доступ на сервере.
                  </p>
                )}

                <button onClick={() => void lock()}>
                  <LockKeyhole size={17} />
                  {trusted ? "Выйти с этого устройства" : "Заблокировать"}
                </button>
                <button onClick={async () => {
                  await deleteDevice(thisDevice().id).catch(() => {})
                  await clearTrust()
                  setError("Устройство забыто: следующий вход с паролями.")
                }}>
                  Забыть это устройство
                </button>

                <div className="rekey-box">
                  <button
                    type="button"
                    className="outlined"
                    onClick={() => {
                      setShowRekey(v => !v)
                      setRekeyMsg("")
                      setFreshRecovery("")
                    }}
                  >
                    <KeyRound size={16} />
                    Сменить мастер-пароль или recovery-ключ
                  </button>

                  {showRekey && (
                    <form className="rekey-form" onSubmit={e => void handleRekey(e)}>
                      <input
                        type="password"
                        autoComplete="current-password"
                        placeholder="Текущий мастер-пароль"
                        value={oldPass}
                        onChange={e => setOldPass(e.target.value)}
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder="Новый мастер-пароль (мин. 12 символов)"
                        value={newPass}
                        onChange={e => setNewPass(e.target.value)}
                        required
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        placeholder="Повторите новый пароль"
                        value={newPass2}
                        onChange={e => setNewPass2(e.target.value)}
                        required
                      />
                      <label className="import-inline">
                        <input
                          type="checkbox"
                          checked={rotateRec}
                          onChange={e => setRotateRec(e.target.checked)}
                        />
                        Перевыпустить ключ восстановления (старый перестанет работать)
                      </label>
                      <button
                        type="submit"
                        className="primary"
                        disabled={rekeyBusy}
                      >
                        {rekeyBusy ? "Обновление…" : "Сохранить новый пароль"}
                      </button>
                      {rekeyMsg && <p className="muted">{rekeyMsg}</p>}
                      {freshRecovery && (
                        <div>
                          <p><strong>Новый ключ восстановления (сохраните сейчас):</strong></p>
                          <code className="recovery">{freshRecovery}</code>
                        </div>
                      )}
                    </form>
                  )}
                </div>
              </section>

              <section className="panel">
                <h3>Данные и переносимость</h3>

                <StorageMeter
                  usedBytes={cloudStats?.accountedBytes ?? size}
                  limitBytes={cloudStats?.appBudgetBytes ?? 800_000_000}
                  title="Облачное хранилище v2"
                  description="Пообъектное хранение: заметки и вложения отдельными зашифрованными объектами. Бюджет KV до активации R2."
                />
                <p>Заметок: {vault.notes.length} · Изображений: {imagesCount} ({formatBytes(imagesBytes)})</p>
                <p>Корзина: {formatBytes(trashBytes)}</p>
                {cloudStats && (
                  <p className="muted">
                    Учтено в облаке ({cloudStats.provider.toUpperCase()}):
                    {" "}{formatBytes(cloudStats.accountedBytes)}
                    {" "}· объектов: {cloudStats.objectCount}
                    {(cloudStats.notesCount || cloudStats.attachmentsCount) ? (
                      <>
                        {" "}(заметки: {cloudStats.notesCount ?? 0} /{" "}
                        {formatBytes(cloudStats.notesBytes ?? 0)},
                        {" "}вложения: {cloudStats.attachmentsCount ?? 0} /{" "}
                        {formatBytes(cloudStats.attachmentsBytes ?? 0)})
                      </>
                    ) : null}
                    {cloudStats.appBudgetBytes
                      ? ` · бюджет ${formatBytes(cloudStats.appBudgetBytes)}`
                      : ""}
                  </p>
                )}

                <BackendsPanel />

                {dataTask && <p className="muted">{dataTask}</p>}

                <button
                  className="primary full"
                  disabled={busy}
                  onClick={() => void makeBackup()}
                >
                  <Download size={17} />
                  Зашифрованная резервная копия
                </button>

                <button
                  className="outlined full"
                  disabled={busy}
                  onClick={() => void makeExport()}
                >
                  <Download size={17} />
                  Экспорт в Obsidian
                </button>

                <ImportPanel
                  notes={vault.notes}
                  disabled={busy}
                  onImport={added => change(v => ({
                    ...v,
                    notes: [...v.notes, ...added]
                  }))}
                />

                <h3>Обслуживание</h3>
                <p className="muted">
                  Старые версии заметок и удалённые вложения остаются
                  в облаке осиротевшими объектами. Сборка мусора
                  удаляет только их, после подтверждения.
                </p>
                <button
                  className="outlined full"
                  disabled={busy}
                  onClick={() => void collectGarbage()}
                >
                  <Trash2 size={17} />
                  Собрать мусор
                </button>
                {cleanupMessage && <p>{cleanupMessage}</p>}

              </section>

              <section className="panel">
                <h3>Внешний API (быстрое добавление)</h3>
                <ApiAccessPanel disabled={busy} onPullNow={pullInbox} />
              </section>

              <section className="panel">
                <h3>Синхронизация</h3>
                <CloudIndicator sync={syncInfo} />
                <p className="muted">
                  Конфликты двух устройств разрешаются вручную,
                  по умолчанию сохраняются обе версии. Правки без
                  сети ждут в зашифрованной очереди на устройстве
                  и уходят при появлении связи.
                </p>
                <DevicesPanel disabled={busy} />
              </section>

              <section className="panel">
                <h3>Muninn</h3>

                <p>Версия 0.6.11-alpha · Storage &amp; History</p>
                <p>Формат данных: Muninn v2 (пообъектный)</p>
                <p>Ревизия: {session.envelope.revision}</p>

                <p className="muted">
                  Облачный режим: на сервере только
                  зашифрованные данные. Без аналитики,
                  рекламных SDK и внешних CDN.
                </p>
              </section>
            </>
          )}

          {page !== "settings" && !vault.notes.length && (
            <div className="empty">
              <img src="/icon-192.png" alt="" />
              <h2>Добро пожаловать в Muninn</h2>

              <p>
                Начните с первой заметки.
                Данные зашифрованы и хранятся в вашем облаке.
              </p>

              <button className="primary" onClick={create}>
                <Plus size={18} />
                Новая заметка
              </button>
            </div>
          )}
        </div>
      </main>

      <button
        className="new-mobile"
        onClick={create}
        aria-label="Создать заметку"
        title="Создать заметку"
      >
        <Plus size={24} />
      </button>

      <nav className="bottom">
        <button
          className={page === "home" ? "active" : ""}
          onClick={() => go("home")}
        >
          <Home size={20} />Главная
        </button>

        <button
          className={page === "cards" ? "active" : ""}
          onClick={() => go("cards")}
        >
          <LayoutGrid size={20} />Заметки
        </button>

        <button
          className={page === "tasks" ? "active" : ""}
          onClick={() => go("tasks")}
        >
          <ListChecks size={20} />Задачи
        </button>

        <button onClick={() => setDrawer(true)}>
          <Menu size={20} />Ещё
        </button>
      </nav>

      {conflict && showConflicts && (
        <Conflicts
          conflicts={conflict.result.conflicts}
          choices={conflict.choices}
          remoteDeviceName={remoteDeviceName || undefined}
          busy={busy}
          onChoice={(signature, choice) =>
            setConflict(current => current ? {
              ...current,
              choices: { ...current.choices, [signature]: choice }
            } : current)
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
          {toast.note && (
            <button onClick={() => { setEditor(toast.note!); setToast(null) }}>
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
          onCreate={(parent, name) => folderOp(v =>
            createFolder(v, parent ? parent + "/" + name.trim() : name.trim()))}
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
          onColor={(path, color) =>
            folderOp(v => setFolderColor(v, path, color))}
          onDelete={(path, mode) => {
            folderOp(v => deleteFolder(v, path, mode))
            if (folder === path || folder.startsWith(path + "/")) setFolder("")
          }}
        />
      )}

      {paletteOpen && (
        <CommandPalette
          notes={sortNotes(active, { field: "updated", dir: "desc", pinnedFirst: true })}
          commands={([
            { id: "new", label: "Новая заметка", hint: "Создать", run: create },
            { id: "daily", label: "Заметка дня (Сегодня)", hint: "Дневник", run: openDaily },
            { id: "go-tasks", label: "Открыть Задачи", hint: "Раздел", run: () => go("tasks") },
            { id: "go-cards", label: "Открыть Все заметки", hint: "Раздел", run: () => go("cards") },
            { id: "go-graph", label: "Открыть Граф знаний", hint: "Раздел", run: () => go("graph") },
            { id: "go-links", label: "Открыть Ссылки", hint: "Раздел", run: () => go("links") },
            { id: "go-settings", label: "Открыть Настройки", hint: "Раздел", run: () => go("settings") },
            {
              id: "toggle-view",
              label: viewMode === "grid" ? "Вид: Компактный список" : "Вид: Сетка карточек",
              hint: "Оформление",
              run: () => setViewMode(v => (v === "grid" ? "list" : "grid"))
            },
            {
              id: "theme-ember",
              label: "Тема: Тёплая тёмная",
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
              label: "Тема: OLED Black",
              hint: "Оформление",
              run: () => setTheme("oled")
            }
          ] satisfies PaletteCommand[])}
          onOpenNote={setEditor}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {editor && (
        <Editor
          // key по id: переход по wiki-ссылке перемонтирует
          // редактор с черновиком новой заметки.
          key={editor.id}
          session={session}
          allTags={allTagNames}
          allFolders={folders}
          note={editor}
          exists={notesById.has(editor.id)}
          close={() => setEditor(null)}
          save={put}
          notes={vault.notes}
          onOpenNote={setEditor}
          onCreateNote={createTitled}
          saveWithRename={saveWithRename}
        />
      )}
    </div>
  )
}
