import {
  useState,
  useEffect,
  useRef
} from "react"

import {
  Home,
  LayoutGrid,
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
  ChevronDown
} from "lucide-react"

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
  base64,
  MAX_DATA_BYTES
} from "./core/crypto"

import {
  loadHeader,
  loadRemoteState,
  notePayloadHash,
  openV2WithKey,
  persistV2,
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
  groupTasks,
  markTasks,
  stripTaskMarkers,
  toggleTask as toggleTaskBody
} from "./core/tasks"
import { StorageMeter } from "./components/StorageMeter"
import BackendsPanel from "./components/BackendsPanel"
import ImportPanel from "./components/ImportPanel"
import { formatBytes, base64PayloadBytes } from "./core/storage-usage"
import {
  CloudError,
  deleteDevice,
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
  const [query, setQuery] = useState("")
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

  const active = vault.notes.filter(
    n => !n.archived && !n.deleted
  )

  const folders = [...new Set(
    active.map(n => n.folder || "Входящие")
  )].sort()

  const tasks = active.flatMap(tasksFromNote)

  const openTasks = tasks.filter(t => !t.done)
  const taskGroups = groupTasks(tasks, formatDate(new Date()))

  const imagesBytes = vault.notes.reduce(
    (sum, n) => sum + n.images.reduce(
      (a, i) => a + (i.size ??
        (i.data ? base64PayloadBytes(i.data) : 0)), 0), 0)
  const thumbsBytes = vault.notes.reduce(
    (sum, n) => sum + n.images.reduce(
      (a, i) => a + (i.thumb
        ? base64PayloadBytes(i.thumb) : 0), 0), 0)
  // Логический размер без base64 в памяти: текст заметок плюс
  // реальные байты оригиналов и миниатюр.
  const size = new TextEncoder().encode(
    JSON.stringify({
      ...vault,
      notes: vault.notes.map(n => ({
        ...n,
        images: n.images.map(i => ({
          ...i, data: undefined, thumb: undefined
        }))
      }))
    })
  ).byteLength + imagesBytes + thumbsBytes
  const imagesCount = vault.notes.reduce(
    (sum, n) => sum + n.images.length, 0)
  const trashBytes = vault.notes.filter(n => n.deleted).reduce(
    (sum, n) => sum + new TextEncoder().encode(
      JSON.stringify(n)).byteLength, 0)

  useEffect(() => {
    if (page !== "settings") return
    getStorageStats().then(setCloudStats).catch(() => {})
  }, [page, session.envelope.revision])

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
        searchRef.current?.focus()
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

  // Автоповтор очереди: сеть вернулась, вкладка снова видна,
  // либо раз в минуту. Незакрытый конфликт автоповтор не трогает.
  useEffect(() => {
    const retry = () => {
      if (!awaitingOfferRef.current) void retryPending()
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
    run(put({
      ...n,
      ...update,
      updated: Date.now()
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
    const n = vault.notes.find(x => x.id === noteId)

    if (!n) return

    patch(n, { body: toggleTaskBody(n, taskId) })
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

  const lower = query.trim().toLowerCase()

  const selection = vault.notes.filter(n => {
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

    return [
      n.title,
      n.body,
      n.folder,
      ...n.tags
    ].join(" ").toLowerCase().includes(lower)
  })

  selection.sort((a, b) =>
    page === "feed"
      ? b.created - a.created
      : Number(b.pinned) - Number(a.pinned)
        || b.updated - a.updated
  )

  const links = page === "links"
    ? [...new Map(
        selection.flatMap(n =>
          [...n.body.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)]
            .map(m => {
              const url = m[0].replace(/[.,;:!?]+$/, "")
              return [url, { url, note: n }] as const
            })
        )
      ).values()]
    : []

  const linkCount = new Set(
    active.flatMap(n =>
      [...n.body.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)].map(m =>
        m[0].replace(/[.,;:!?]+$/, "")
      )
    )
  ).size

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
    const date = new Date(n.updated).toLocaleDateString(
      "ru-RU",
      { day: "numeric", month: "short" }
    )

    const isSelected = bulk.selected.has(n.id)
    return (
      <article
        key={n.id}
        className={"card color-" + n.color +
          (selectMode && isSelected ? " card-selected" : "")}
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
          {selectMode && (
            <span className={"select-check" + (isSelected ? " on" : "")}>
              {isSelected && <Check size={15} />}
            </span>
          )}

          <div className="row">
            <strong>{noteTitle(n)}</strong>

            {n.pinned && (
              <Pin className="accent" size={15} />
            )}
          </div>

          <div className="excerpt">
            {page === "feed"
              ? stripTaskMarkers(n.body)
              : stripTaskMarkers(n.body).slice(0, 350)}
          </div>

          {n.tags.length > 0 && (
            <div className="tags">
              {n.tags.map(t => (
                <span key={t}>#{t}</span>
              ))}
            </div>
          )}

          <small>
            {n.folder || "Входящие"} · {date}
          </small>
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
              <button
                title="Закрепить"
                onClick={() => patch(n, { pinned: !n.pinned })}
              >
                <Pin size={16} />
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
                  ? <RotateCcw size={16} />
                  : <Archive size={16} />}
              </button>

              <button
                title="В корзину"
                onClick={() => patch(n, { deleted: true })}
              >
                <Trash2 size={16} />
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
    const note = vault.notes.find(
      n => n.id === task.noteId
    )

    if (!note) return null

    return (
      <div className="task" key={task.id}>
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
          className={task.done ? "task-done" : ""}
          onClick={() => setEditor(note)}
        >
          {task.title}
        </button>

        {task.priority > 0 && (
          <span title="Приоритет">{["", "🔼", "⏫", "🔺"][task.priority]}</span>
        )}
        {task.due && (
          <small className="due" data-overdue={
            !task.done && task.due < formatDate(new Date())}>
            📅 {task.due.split("-").reverse().join(".")}
          </small>
        )}

        <small>{noteTitle(note)}</small>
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

        <div className="row">
          <button className="flex" onClick={openDaily}>
            <CalendarDays size={17} />
            Заметка дня
          </button>
          <button
            className="flex"
            onClick={() => setTemplateMenu(!templateMenu)}
          >
            <LayoutTemplate size={17} />
            Из шаблона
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
                    {active.filter(n => n.pinned).length}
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
        {foldersOpen && (<>
        <FolderTree
          nodes={buildFullTree({ notes: active, folders: vault.folders })}
          selected={folder || null}
          onSelect={f => { go("cards"); setFolder(f) }}
          onAction={(action, node) =>
            setFolderDialog({ mode: action, node } as FolderDialogState)}
        />
        <button
          className="folder-add"
          disabled={busy}
          onClick={() => setFolderDialog({ mode: "create", node: null })}
        >
          + Новая папка
        </button>
        </>)}
        <div className="section-label">Теги</div>
        <nav>
          {collectTagStatistics(active).slice(0, 20).map(t => (
            <button key={t.name} onClick={() => {
              go("cards"); setQuery("#" + t.name)
            }}>
              #{t.name} <span className="badge">{t.count}</span>
            </button>
          ))}
        </nav>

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
          <StorageMeter
            compact
            usedBytes={size}
            limitBytes={800_000_000}
            title="Облако (KV)"
            onManage={() => { setPage("settings"); setDrawer(false) }}
          />
          <CloudIndicator sync={syncInfo} />

          <button disabled={busy} onClick={() => void lock()}>
            <LockKeyhole size={17} />
            {trusted ? "Выйти с этого устройства" : "Заблокировать"}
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
              <button onClick={() => setQuery("")}>
                <X size={15} />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>

          <div className="header-status">
            <CloudIndicator sync={syncInfo} />
            <button
              disabled={busy}
              onClick={() => void lock()}
              title={trusted ? "Выйти с этого устройства" : "Заблокировать"}
            >
              <LockKeyhole size={18} />
            </button>
            <img className="avatar" src="/icon-192.png" alt="" />
          </div>
        </header>

        <div className="content">
          <div className="row">
            <h1>{currentTitle}</h1>

            <div className="spacer" />

            {["home", "cards", "favorites", "archive", "trash", "feed"]
              .includes(page) && (
              <button
                aria-pressed={selectMode}
                onClick={() => {
                  if (selectMode) bulk.clear()
                  setSelectMode(!selectMode)
                }}
              >
                <CheckSquare size={17} />
                {selectMode ? "Готово" : "Выбрать"}
              </button>
            )}

            <button
              className="primary desktop"
              onClick={create}
            >
              <Plus size={18} />
              Заметка
            </button>
          </div>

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
            <div className="quick">
              <textarea
                disabled={busy}
                rows={2}
                value={quick}
                spellCheck={false}
                maxLength={100000}
                placeholder="Мысль или задача… #тег @Папка завтра !!"
                onChange={e => setQuick(e.target.value)}
                onKeyDown={e => {
                  if (e.ctrlKey && e.key === "Enter") {
                    e.preventDefault()
                    run(addQuick(page === "tasks" ? "task" : "note"))
                  }
                }}
              />

              <div className="row wrap">
                <small>Ctrl + Enter</small>

                <div className="spacer" />

                {page === "home" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={openDaily}
                    title="Открыть заметку дня"
                  >
                    <CalendarDays size={17} />
                    Заметка дня
                  </button>
                )}

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => run(pasteFromClipboard())}
                  title="Вставить картинку из буфера обмена (Ctrl+V)"
                >
                  <ClipboardPaste size={17} />
                  Из буфера
                </button>

                <label className="file-button">
                  <ImagePlus size={17} />
                  Картинка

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
                  <ListChecks size={17} />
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
                    disabled={busy}
                    onClick={() => run(addQuick())}
                  >
                    Добавить
                  </button>
                )}
              </div>
            </div>
          )}

          {page === "home" && (
            <>
              <section className="panel">
                <div className="row">
                  <h3>Задачи</h3>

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

              <h3>Закреплённые</h3>

              <div className="grid">
                {active.filter(n => n.pinned).map(renderCard)}
              </div>

              <h3>Последние заметки</h3>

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
            <div className={page === "feed" ? "feed" : "grid"}>
              {selection.map(renderCard)}

              {!selection.length && (
                <p className="muted">
                  Здесь пока ничего нет
                </p>
              )}
            </div>
          )}

          {page === "tasks" && (
            <section className="panel">
              <h3>Открытые · {openTasks.length}</h3>

              {([
                ["Просрочено", taskGroups.overdue],
                ["Сегодня", taskGroups.today],
                ["Ближайшие 7 дней", taskGroups.soon],
                ["Позже", taskGroups.later],
                ["Без срока", taskGroups.none]
              ] as const).map(([label, list]) => list.length > 0 && (
                <div key={label}>
                  <h4>{label} · {list.length}</h4>
                  {list.map(renderTask)}
                </div>
              ))}

              <h3>Выполненные</h3>

              {tasks.filter(t => t.done).map(renderTask)}

              {!tasks.length && (
                <p className="muted">
                  Создайте задачу или добавьте
                  - [ ] в Markdown-заметке.
                </p>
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
                    {" "}(текущий снимок {formatBytes(cloudStats.activeBytes)},
                    {" "}история {formatBytes(cloudStats.historyBytes)},
                    {" "}снимков: {cloudStats.objectCount})
                    {cloudStats.appBudgetBytes
                      ? ` · бюджет приложения ${formatBytes(cloudStats.appBudgetBytes)}`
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

                <p>Версия 0.6.3-alpha · Storage &amp; History</p>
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
        <button onClick={() => go("home")}>
          <Home size={20} />Главная
        </button>

        <button onClick={() => go("feed")}>
          <MessageSquare size={20} />Лента
        </button>

        <button onClick={() => go("tasks")}>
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

      {editor && (
        <Editor
          // key по id: переход по wiki-ссылке перемонтирует
          // редактор с черновиком новой заметки.
          key={editor.id}
          session={session}
          allTags={collectTagStatistics(active).map(t => t.name)}
          note={editor}
          exists={vault.notes.some(n => n.id === editor.id)}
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
