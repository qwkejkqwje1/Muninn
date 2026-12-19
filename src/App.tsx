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
  Check,
  CheckSquare
} from "lucide-react"

import Unlock from "./components/Unlock"
import Editor from "./components/Editor"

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

import { loadHeader, persistV2 } from "./core/vault-v2"
import CloudIndicator from "./components/CloudIndicator"
import { StorageMeter } from "./components/StorageMeter"
import ImportPanel from "./components/ImportPanel"
import { formatBytes, base64PayloadBytes } from "./core/storage-usage"
import {
  getStorageStats,
  getHead2,
  listObjects,
  cleanupObjects,
  type CloudStorageStats
} from "./core/cloud-client"
import Gallery, { Thumb } from "./components/Gallery"
import { hydrateVault } from "./core/attachment-cache"
import { createThumbnailSafe } from "./core/thumbnails"
import { findOrphans } from "./core/orphans"
import { processImage } from "./core/image-processing"
import { FolderTree } from "./components/organization/FolderTree"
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

const navigation = [
  { id: "home", name: "Главная", icon: Home },
  { id: "cards", name: "Карточки", icon: LayoutGrid },
  { id: "feed", name: "Лента", icon: MessageSquare },
  { id: "tasks", name: "Задачи", icon: ListChecks },
  { id: "links", name: "Ссылки", icon: Link2 },
  { id: "favorites", name: "Избранное", icon: Star },
  { id: "archive", name: "Архив", icon: Archive },
  { id: "trash", name: "Корзина", icon: Trash2 },
  { id: "settings", name: "Настройки", icon: Settings }
] as const

const themes = ["graphite", "paper", "oled"]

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

  useEffect(() => {
    if (!window.isSecureContext || !crypto.subtle) {
      setFatal("Требуется HTTPS или localhost.")
      return
    }

    loadHeader()
      .then(setExisting)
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
        onOpen={setSession}
      />
    )
  }

  return (
    <Workspace
      initial={session}
      lock={() => {
        document.documentElement.style.visibility = "hidden"
        location.reload()
      }}
    />
  )
}

function Workspace({
  initial,
  lock
}: {
  initial: Session
  lock: () => void
}) {
  const [session, setSession] = useState(initial)
  const sessionRef = useRef(initial)

  const writing = useRef(false)

  const [page, setPage] = useState<Page>(readStartPage)
  const [start, setStart] = useState<StartPage>(readStartPage)

  const [theme, setTheme] = useState(() => {
    const t = localStorage.getItem("muninn.theme")
    return t && themes.includes(t) ? t : "graphite"
  })

  const [minutes, setMinutes] = useState(() => {
    const value = Number(
      localStorage.getItem("muninn.lock") ?? 15
    )

    return [1, 5, 15, 30, 60].includes(value)
      ? value
      : 15
  })

  const [drawer, setDrawer] = useState(false)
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
  const [bulkTag, setBulkTag] = useState("")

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

  useEffect(() => {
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
  }, [minutes, lock])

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

  async function change(
    transform: (v: Vault) => Vault
  ) {
    if (writing.current) {
      throw new Error("Дождитесь окончания сохранения.")
    }

    writing.current = true
    setBusy(true)
    setError("")

    try {
      const before = sessionRef.current
      const nextVault = transform(before.vault)

      const next = await persistV2(before, nextVault)

      sessionRef.current = next
      setSession(next)
    } finally {
      writing.current = false
      setBusy(false)
    }
  }

  function run(action: Promise<void>) {
    action.catch(e => {
      setError(
        e instanceof Error
          ? e.message
          : "Не удалось сохранить данные."
      )
    })
  }

  async function put(n: Note) {
    await change(v => ({
      ...v,
      notes: v.notes.some(x => x.id === n.id)
        ? v.notes.map(x => x.id === n.id ? n : x)
        : [n, ...v.notes]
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

  function toggleTask(noteId: string, line: number) {
    const n = vault.notes.find(x => x.id === noteId)

    if (!n) return

    const lines = n.body.split("\n")

    lines[line] = lines[line].replace(
      /^(\s*[-*+] \[)([ xX])(\])/,
      (_, before, current, after) =>
        before + (current === " " ? "x" : " ") + after
    )

    patch(n, { body: lines.join("\n") })
  }

  async function addQuick(asTask = false) {
    const text = quick.trim()

    if (!text || busy) return

    const n = newNote(
      asTask ? "- [ ] " + text : text
    )

    n.folder = folder || "Входящие"

    if (asTask) {
      n.title = text.slice(0, 100)
    }

    await put(n)
    setQuick("")
  }

  async function addQuickImages(files: FileList) {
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
    const n = newNote(quick.trim())
    n.folder = folder || "Входящие"
    n.images = images
    await put(n)
    setQuick("")
  }

  function create() {
    setDrawer(false)

    const n = newNote()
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
              ? n.body
              : n.body.slice(0, 350)}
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
            task.line
          )}
        />

        <button
          className={task.done ? "task-done" : ""}
          onClick={() => setEditor(note)}
        >
          {task.title}
        </button>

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
          <img src="/icon-192.png" alt="" />

          <div>
            <strong>Muninn</strong>
            <small>Личное пространство</small>
          </div>
        </div>

        <button className="primary full" onClick={create}>
          <Plus size={18} />
          Создать заметку
        </button>

        <nav>
          {navigation.map(item => {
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
              </button>
            )
          })}
        </nav>

        <div className="section-label">Папки</div>
        <FolderTree
          nodes={buildFolderTree(active)}
          selected={folder || null}
          onSelect={f => { go("cards"); setFolder(f) }}
        />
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

        <div className="sidebar-footer">
          <StorageMeter
            compact
            usedBytes={size}
            limitBytes={800_000_000}
            title="Облако (KV)"
            onManage={() => { setPage("settings"); setDrawer(false) }}
          />
          <CloudIndicator />

          <button disabled={busy} onClick={lock}>
            <LockKeyhole size={17} />
            Заблокировать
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
                  page === "tasks"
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

          <button
            disabled={busy}
            onClick={lock}
            title="Заблокировать"
          >
            <LockKeyhole size={18} />
          </button>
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

          {page === "home" && (
            <p className="muted">
              {active.length} заметок · {openTasks.length}
              {" "}открытых задач
            </p>
          )}

          {["home", "feed", "tasks"].includes(page) && (
            <div className="quick">
              <textarea
                disabled={busy}
                rows={2}
                value={quick}
                spellCheck={false}
                maxLength={100000}
                placeholder={page === "tasks"
                  ? "Добавить задачу…"
                  : "Записать мысль, ссылку или задачу…"}
                onChange={e => setQuick(e.target.value)}
                onKeyDown={e => {
                  if (e.ctrlKey && e.key === "Enter") {
                    e.preventDefault()
                    run(addQuick(page === "tasks"))
                  }
                }}
              />

              <div className="row wrap">
                <small>Ctrl + Enter</small>

                <div className="spacer" />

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
                  onClick={() => run(addQuick(true))}
                >
                  <ListChecks size={17} />
                  Задача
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

              {openTasks.map(renderTask)}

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
                    <option value="graphite">Graphite</option>
                    <option value="paper">Paper</option>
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
                <h3>Безопасность</h3>

                <label className="setting">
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

                <button onClick={lock}>
                  <LockKeyhole size={17} />
                  Заблокировать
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
                <h3>Muninn</h3>

                <p>Версия 0.2.1-alpha · Import</p>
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
                Создать заметку
              </button>
            </div>
          )}
        </div>
      </main>

      <nav className="bottom">
        <button onClick={() => go("home")}>
          <Home size={20} />Главная
        </button>

        <button onClick={() => go("feed")}>
          <MessageSquare size={20} />Лента
        </button>

        <button className="new-mobile" onClick={create}>
          <Plus size={24} />
        </button>

        <button onClick={() => go("tasks")}>
          <ListChecks size={20} />Задачи
        </button>

        <button onClick={() => setDrawer(true)}>
          <Menu size={20} />Ещё
        </button>
      </nav>

      {gallery && (
        <Gallery
          session={session}
          images={gallery.images}
          index={gallery.index}
          close={() => setGallery(null)}
        />
      )}

      {editor && (
        <Editor
        session={session}
        allTags={collectTagStatistics(active).map(t => t.name)}
          note={editor}
          exists={vault.notes.some(n => n.id === editor.id)}
          close={() => setEditor(null)}
          save={put}
        />
      )}
    </div>
  )
}
