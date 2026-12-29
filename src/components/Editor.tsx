import { safeFolder } from "../core/organization/folders"
import { mergeFields } from "../core/merge"
import { lineKey } from "../core/merge-text"
import { ReminderField } from "./reminders"
import { confirmDialog } from "./ConfirmDialog"
import { WikiHover } from "./WikiHover"
import { hasMention, linkMention, remarkCallouts } from "../core/obsidian"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"

import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import {
  X,
  Check,
  ImagePlus,
  Eye,
  Pencil,
  ListTree,
  Waypoints,
  History,
  Pin,
  Clock,
  Archive,
  Trash2,
  RotateCcw,
  Folder,
  ArrowLeft,
  ArrowRight,
  Paperclip,
  Download,
  Share2
} from "lucide-react"
import { loadFileAttachment } from "../core/attachment-cache"
import { downloadBlob } from "../core/portable"
import type { FileAttachment } from "../core/models"

import {
  type Note,
  type ImageData,
  noteTitle
} from "../core/models"
import { formatNoteDateTime } from "../core/note-display"
import {
  buildLinkIndex,
  normalizeTitle,
  parseWikiLinks,
  planRename,
  resolveTitle
} from "../core/links"
import {
  remarkWikiLinks,
  wikiTitleFromHref
} from "../core/editor/remark-wiki"
import { outlineOf } from "../core/editor/markdown-tokens"
import {
  MarkdownEditor,
  type MarkdownEditorHandle
} from "./editor/MarkdownEditor"
import { Graph } from "./Graph"

import { base64, type Session } from "../core/crypto"
import { getImageQuality, processImage, type ProcessedImage } from "../core/image-processing"
import { formatBytes, base64PayloadBytes } from "../core/storage-usage"
import { ImageUploader } from "./ImageUploader"
import { deferred } from "./lazy"

const InkEditor = deferred(() => import("./ink/InkEditor").then(m => m.InkEditor))
const ShareDialog = deferred(() => import("./ShareDialog").then(m => m.default))
import { FormattingToolbar } from "./editor/FormattingToolbar"
import { TagInput } from "./organization/TagInput"
import { extractHashtags } from "../core/organization/tags"
import {
  parseProperties, propertyText, setProperty
} from "../core/properties"
import { remarkHighlight } from "../core/editor/remark-highlight"
import { createThumbnailSafe } from "../core/thumbnails"
import { loadAttachment } from "../core/attachment-cache"
import HistoryPanel from "./HistoryPanel"
import { LinkPreviews } from "./LinkPreviews"
import { noteLinks } from "../core/link-preview"
import { loadThumb } from "../core/lazy-thumb"
import { editorDropRoute, installImagePaste, splitFiles } from "../core/paste"
import { markCheckpoint } from "../core/history"
import {
  imageIdFromSrc,
  imageMarkdown,
  inlineImageIds,
  muninnUrlTransform
} from "../core/editor/inline-images"
import Gallery, {
  Thumb,
  LoadProgress,
  useFullImage
} from "./Gallery"

interface Props {
  session: Session
  note: Note
  exists: boolean
  close: () => void
  save: (n: Note) => Promise<void>
  allTags?: string[]
  allFolders?: string[]
  // Все заметки хранилища: индекс wiki-ссылок, backlinks,
  // локальный граф и план переименования строятся по ним.
  notes: Note[]
  // Переход к другой заметке из ссылки/backlinks/графа. Текущий
  // черновик перед переходом сохраняется самим Editor.
  onOpenNote: (note: Note) => void
  // Создание заметки по несуществующей [[ссылке]] после
  // подтверждения владельца.
  onCreateNote: (title: string) => void
  // Сохранение переименованной заметки вместе с обновлёнными
  // ссылками одним change() в App.
  saveWithRename: (
    note: Note,
    renamed: { id: string; body: string }[]
  ) => Promise<void>
  // Встроенный режим в двухпанельном интерфейсе (без модальной подложки).
  inline?: boolean
  onDeleteForever?: (id: string) => void
  canBack?: boolean
  canForward?: boolean
  onBack?: () => void
  onForward?: () => void
  // Живой заголовок черновика — для вкладки открытой заметки.
  onDraftTitle?: (id: string, title: string) => void
  // Живая версия заметки из хранилища: чужая правка вливается
  // в черновик слиянием от базы, курсор сохраняется.
  live?: Note
  onAbsorb?: (live: Note) => void
}

function readEditorSettings() {
  const fontSize = Number(
    localStorage.getItem("muninn.editorFont") ?? 17
  )
  return {
    lineNumbers:
      localStorage.getItem("muninn.editorNumbers") === "1",
    fontSize: [13, 15, 17, 19].includes(fontSize)
      ? fontSize
      : 17
  }
}

type Status = "saved" | "dirty" | "saving" | "error"

function parseTags(tags: string): string[] {
  return [...new Set(
    tags.split(",")
      .map(t => t.trim().replace(/^#/, ""))
      .filter(Boolean)
  )]
}

function normalized(draft: Note, tags: string): Note {
  const folder = safeFolder(draft.folder) || "Входящие"
  return {
    ...draft,
    folder,
    tags: [...new Set([
      ...parseTags(tags),
      ...extractHashtags(draft.body)
    ])]
  }
}

function snapshot(n: Note): string {
  // Не сериализуем base64-данные картинок на каждое нажатие клавиши —
  // достаточно их идентификаторов и имён.
  return JSON.stringify({
    title: n.title,
    body: n.body,
    folder: n.folder,
    tags: n.tags,
    color: n.color,
    pinned: n.pinned,
    archived: n.archived,
    deleted: n.deleted,
    images: n.images.map(i => i.id + ":" + i.name),
    files: (n.files ?? []).map(f => f.id + ":" + f.name)
  })
}

export function isEmpty(n: Note): boolean {
  return !n.title.trim()
    && !n.body.trim()
    && n.images.length === 0
    && (n.files?.length ?? 0) === 0
}

// Escape закрывает редактор, только когда поверх него нет холста
// рисования или загрузчика картинок: иначе несохранённый рисунок
// или выбранные картинки пропали бы без вопроса.
export function shouldFinishOnEscape(
  inline: boolean,
  overlayOpen: boolean
): boolean {
  return !inline && !overlayOpen
}

// Восстановление версии возвращает и её вложения, а не только
// текст: иначе картинки и файлы версии терялись при откате.
export function restoreVersionDraft(old: Note, version: Note): Note {
  return {
    ...old,
    title: version.title,
    body: version.body,
    tags: version.tags,
    images: [...version.images],
    files: [...(version.files ?? [])]
  }
}

// Слияние вложений с лимитом по актуальному списку: два быстрых
// добавления не затирают друг друга, а не влезшее честно видно
// вызывающему (kept короче added), а не считается добавленным.
export function mergeAttachments<T>(
  current: T[],
  added: T[],
  limit = 10
): { items: T[]; kept: T[]; dropped: number } {
  const room = Math.max(0, limit - current.length)
  const kept = added.slice(0, room)
  return {
    items: [...current, ...kept],
    kept,
    dropped: added.length - kept.length
  }
}

export default function Editor({
  session,
  note,
  exists,
  close,
  save,
  allTags = [],
  allFolders = [],
  notes,
  onOpenNote,
  onCreateNote,
  saveWithRename,
  inline = false,
  onDeleteForever,
  canBack = false,
  canForward = false,
  onBack,
  onForward,
  onDraftTitle,
  live,
  onAbsorb
}: Props) {
  const [draft, setDraft] = useState<Note>(note)
  const [tags, setTags] = useState(note.tags.join(", "))
  const [preview, setPreview] = useState(false)
  const [imgBusy, setImgBusy] = useState(false)
  const [uploader, setUploader] = useState(false)
  const [ink, setInk] = useState(false)
  const [inkBase, setInkBase] = useState<ImageBitmap | undefined>()
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null)
  const [showOutline, setShowOutline] = useState(false)
  const [showGraph, setShowGraph] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const editorHandleRef =
    useRef<MarkdownEditorHandle | null>(null)
  const [editorSettings] = useState(readEditorSettings)
  const [status, setStatus] = useState<Status>("saved")
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [error, setError] = useState("")
  const [newPropKey, setNewPropKey] = useState("")
  const [newPropValue, setNewPropValue] = useState("")

  const draftRef = useRef(draft)
  // Синхронные зеркала списков вложений: добавление обновляет их
  // сразу, не дожидаясь рендера, поэтому второе быстрое добавление
  // видит результат первого и не затирает его. Внешние изменения
  // черновика (удаление, восстановление версии, чужая правка)
  // подтягиваются в зеркала при рендере ниже.
  const imagesRef = useRef(draft.images)
  const filesRef = useRef(draft.files ?? [])
  useEffect(() => {
    onDraftTitle?.(draft.id, draft.title)
  }, [draft.id, draft.title, onDraftTitle])
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [downloadingFileId, setDownloadingFileId] = useState<string | null>(null)

  async function addFiles(list: FileList | File[] | null) {
    if (!list?.length) return
    const added: FileAttachment[] = []
    let truncated = false
    for (const raw of Array.from(list)) {
      // Больше лимита в заметку не влезет в любом случае: лишние
      // файлы не читаем в память, но честно сообщаем о лимите.
      if (added.length >= 10) {
        truncated = true
        break
      }
      if (raw.size > 10 * 1024 * 1024) {
        setError(`Файл «${raw.name}» больше 10 МиБ.`)
        continue
      }
      const bytes = new Uint8Array(await raw.arrayBuffer())
      added.push({
        id: crypto.randomUUID(),
        name: raw.name.slice(0, 255),
        type: raw.type || "application/octet-stream",
        size: bytes.length,
        data: base64(bytes)
      })
    }
    if (!added.length) return
    // Список перечитываем после await по синхронному зеркалу:
    // параллельное добавление, успевшее раньше, не затирается.
    const merged = mergeAttachments(filesRef.current, added)
    filesRef.current = merged.items
    if (merged.kept.length) {
      const kept = merged.kept
      setDraft(old => ({
        ...old,
        files: mergeAttachments(old.files ?? [], kept).items
      }))
    }
    if (merged.dropped || truncated) {
      setError("Не более 10 файлов в одной заметке.")
    }
  }

  async function downloadAttachedFile(file: FileAttachment) {
    setDownloadingFileId(file.id)
    setError("")
    try {
      const blob = await loadFileAttachment(session, file)
      downloadBlob(blob, file.name)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось скачать файл.")
    } finally {
      setDownloadingFileId(null)
    }
  }
  const tagsRef = useRef(tags)
  const existsRef = useRef(exists)
  const savingRef = useRef(false)
  const queuedRef = useRef(false)
  // Заголовок, с которым заметка последний раз сохранялась:
  // переименование ловится сравнением при сохранении.
  const savedTitleRef = useRef(note.title)
  const notesRef = useRef(notes)
  notesRef.current = notes
  const savedSnapshotRef = useRef(
    snapshot(normalized(note, note.tags.join(", ")))
  )

  // База черновика: версия, от которой редактор стартовал или
  // которую последний раз поглотил/сохранил.
  const baseRef = useRef<Note>(note)
  const liveRef = useRef(live)
  liveRef.current = live
  useEffect(() => {
    if (!live || live.id !== draftRef.current.id) return
    const base = baseRef.current
    if (live === base) return
    const contentKey = (n: Note) => snapshot({
      ...normalized(n, n.tags.join(", ")),
      body: n.body.split("\n").map(lineKey).join("\n")
    })
    // Собственные автосейвы и перевыпуск маркеров задач —
    // не чужая правка, редактор не дёргаем.
    if (contentKey(live) === contentKey(base)) {
      baseRef.current = live
      return
    }
    const current = normalized(draftRef.current, tagsRef.current)
    const merged = mergeFields(base, current, live)
    if (!merged) return // настоящий конфликт — диалог слияния
    baseRef.current = live
    onAbsorb?.(live)
    const next = { ...merged, updated: current.updated }
    if (contentKey(next) === contentKey(current)) {
      savedSnapshotRef.current =
        snapshot(normalized(live, live.tags.join(", ")))
      setStatus("saved")
      return
    }
    setDraft(next)
    const mergedTags = parseTags(next.tags.join(", "))
    if (mergedTags.join(",") !== parseTags(tagsRef.current).join(",")) {
      setTags(next.tags.join(", "))
    }
    savedSnapshotRef.current =
      snapshot(normalized(live, live.tags.join(", ")))
    savedTitleRef.current = live.title
    setStatus(
      snapshot(normalized(next, next.tags.join(", "))) ===
        savedSnapshotRef.current ? "saved" : "dirty")
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])

  draftRef.current = draft
  tagsRef.current = tags
  if (draft.images !== imagesRef.current) {
    imagesRef.current = draft.images
  }
  if ((draft.files ?? []) !== filesRef.current) {
    filesRef.current = draft.files ?? []
  }

  const persist = useCallback(async (): Promise<boolean> => {
    if (savingRef.current) {
      queuedRef.current = true
      return true
    }

    savingRef.current = true

    try {
      for (;;) {
        queuedRef.current = false

        const current = normalized(
          draftRef.current,
          tagsRef.current
        )
        const snap = snapshot(current)

        if (snap === savedSnapshotRef.current) {
          setStatus("saved")
          return true
        }

        if (!existsRef.current && isEmpty(current)) {
          setStatus("dirty")
          return true
        }

        setStatus("saving")

        try {
          const toSave = { ...current, updated: Date.now() }
          const renamed =
            existsRef.current && savedTitleRef.current.trim()
              ? planRename(
                  notesRef.current,
                  current.id,
                  savedTitleRef.current,
                  current.title
                )
              : []

          if (renamed.length) {
            // Переименование: предложить обновить [[ссылки]] в
            // других заметках. Отказ не повторяется при каждом
            // автосейве — заголовок всё равно считается новым.
            const list = renamed
              .map(item => "• " + noteTitle(item.note))
              .join("\n")
            if (await confirmDialog({
              title: "Обновить ссылки",
              message:
                `Заголовок изменён: «${savedTitleRef.current}» → ` +
                `«${current.title}».\n\nОбновить ссылки ` +
                `[[${savedTitleRef.current}]] в заметках:\n${list}`,
              confirmLabel: "Обновить ссылки",
              cancelLabel: "Только заголовок"
            })) {
              await saveWithRename(
                toSave,
                renamed.map(item => ({
                  id: item.note.id,
                  body: item.body
                }))
              )
            } else {
              await save(toSave)
            }
          } else {
            await save(toSave)
          }
        } catch (e) {
          setStatus("error")
          setError(
            e instanceof Error
              ? e.message
              : "Ошибка сохранения."
          )
          return false
        }

        savedSnapshotRef.current = snap
        baseRef.current = current
        savedTitleRef.current = current.title
        existsRef.current = true
        setSavedAt(new Date())
        setError("")

        if (!queuedRef.current) {
          setStatus("saved")
          return true
        }
      }
    } finally {
      savingRef.current = false
    }
  }, [save, saveWithRename])

  useEffect(() => {
    const current = normalized(draft, tags)

    if (snapshot(current) === savedSnapshotRef.current) {
      return
    }

    setStatus("dirty")

    const timer = window.setTimeout(() => {
      void persist()
    }, 3000)

    return () => window.clearTimeout(timer)
  }, [draft, tags, persist])

  // Переключение вкладки/закрытие размонтирует редактор: несохранённое
  // за последние секунды не теряем, сохраняем при размонтировании.
  const persistRef = useRef(persist)
  persistRef.current = persist
  useEffect(() => () => { void persistRef.current() }, [])

  // Свернули приложение — сохраняем сразу, не дожидаясь паузы.
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === "hidden") void persist()
    }
    document.addEventListener("visibilitychange", flush)
    return () => document.removeEventListener("visibilitychange", flush)
  }, [persist])

  const inlineIds = inlineImageIds(draft.body)
  const [thumbsReady, setThumbsReady] = useState(0)

  useEffect(() => {
    let alive = true
    void Promise.all(draft.images.map(loadThumb)).then(() => {
      if (alive) setThumbsReady(n => n + 1)
    })
    return () => { alive = false }
  }, [draft.images])

  // Новая ссылка на массив заставляет редактор перерисовать превью.
  const inlineImages = useMemo(() => {
    void thumbsReady // миниатюры дописываются в те же объекты
    return [...draft.images]
  }, [draft.images, thumbsReady])

  const finish = useCallback(async () => {
    const ok = await persist()

    if (ok) {
      close()
      return
    }

    if (await confirmDialog({
      title: "Изменения не сохранены",
      message: "Не удалось сохранить изменения. Закрыть редактор и потерять их?",
      confirmLabel: "Закрыть и потерять",
      cancelLabel: "Остаться",
      danger: true
    })) {
      close()
    }
  }, [persist, close])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") {
        e.preventDefault()
        void persist()
      }

      // Открытый холст рисования или загрузчик картинок: Escape
      // не закрывает заметку под ними, рисунок не теряется молча.
      if (e.key === "Escape" &&
          shouldFinishOnEscape(inline, ink || uploader)) {
        // Esc в панели поиска CodeMirror и в автодополнении
        // закрывает их, а не редактор целиком.
        const target = e.target as HTMLElement | null
        if (target?.closest?.(
          ".cm-panel, .cm-tooltip-autocomplete"
        )) {
          return
        }
        e.preventDefault()
        void finish()
      }
    }

    window.addEventListener("keydown", key)

    return () => window.removeEventListener("keydown", key)
  }, [persist, finish, inline, ink, uploader])

  function update(value: Partial<Note>) {
    setDraft(old => ({ ...old, ...value }))
  }

  // Индекс wiki-ссылок по хранилищу с текущим заголовком
  // черновика: переименование в поле заголовка сразу видно
  // автодополнению и подсветке, тело черновика индекс не дёргает.
  const linkIndex = useMemo(() => {
    const withDraft = notes.some(n => n.id === draft.id)
      ? notes.map(n =>
          n.id === draft.id ? { ...n, title: draft.title } : n
        )
      : [...notes, draft]
    return buildLinkIndex(withDraft)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, draft.id, draft.title])

  const mentions = useMemo(
    () => notes.filter(n => n.id !== draft.id && !n.deleted &&
      hasMention(n.body, draft.title)),
    [notes, draft.id, draft.title])

  const backlinks = useMemo(() => {
    const entries = linkIndex.backlinks.get(draft.id)
    if (!entries) return []
    return [...entries.entries()]
      .map(([id, context]) => ({
        note: notes.find(n => n.id === id),
        context
      }))
      .filter(
        (item): item is { note: Note; context: string } =>
          Boolean(item.note)
      )
  }, [linkIndex, notes, draft.id])

  const outgoingCount = useMemo(
    () => new Set(
      parseWikiLinks(draft.body).map(link =>
        normalizeTitle(link.title)
      )
    ).size,
    [draft.body]
  )

  const duplicateCount =
    linkIndex.byTitle.get(normalizeTitle(draft.title))?.length ?? 0

  const outline = useMemo(
    () => outlineOf(draft.body),
    [draft.body]
  )

  // Переход к другой заметке: сначала честно сохранить черновик,
  // иначе автосейв-дебаунс потерял бы последние правки.
  async function navigate(target: Note) {
    if (target.id === draft.id) return
    if (await persist()) {
      onOpenNote(target)
    }
  }

  async function followLink(title: string) {
    const target = resolveTitle(linkIndex, title)
    if (target) {
      await navigate(target)
      return
    }
    if (await confirmDialog({
      title: "Создать заметку",
      message: `Заметки «${title}» пока нет. Создать её?`,
      confirmLabel: "Создать"
    })) {
      if (await persist()) {
        onCreateNote(title)
      }
    }
  }

  async function addImages(
    files: FileList | File[]
  ): Promise<ImageData[]> {
    const added: ImageData[] = []
    for (const file of [...files]) {
      added.push(...await addImage(file))
    }
    return added
  }

  async function addImage(file: File): Promise<ImageData[]> {
    if (imagesRef.current.length >= 10) {
      setError("Не более 10 изображений в заметке.")
      return []
    }
    try {
      setImgBusy(true)
      const processed = await processImage(file, {
        quality: getImageQuality(),
        maxOutputBytes: 2 * 1024 * 1024
      })
      return await addProcessed([processed], [file.name])
    } catch {
      setError("Не удалось обработать изображение. Допустимы JPG, PNG, WebP.")
      return []
    } finally {
      setImgBusy(false)
    }
  }

  async function addProcessed(
    images: ProcessedImage[],
    names: string[] = []
  ): Promise<ImageData[]> {
    const added: ImageData[] = []
    for (const [i, img] of images.entries()) {
      const image: ImageData = {
        id: crypto.randomUUID(),
        type: img.mime,
        name: (names[i] || "image.webp").slice(0, 255),
        data: base64(new Uint8Array(await img.blob.arrayBuffer())),
        size: img.storedBytes
      }
      const thumb = await createThumbnailSafe(image)
      if (thumb) {
        image.thumb = thumb
        image.thumbType = "image/webp"
      }
      added.push(image)
    }
    // Возвращаем только реально влезшие: вызывающий (холст
    // рисования, загрузчик) по пустому результату понимает, что
    // ничего не добавилось, и не закрывается с потерей работы.
    const merged = mergeAttachments(imagesRef.current, added)
    imagesRef.current = merged.items
    if (merged.kept.length) {
      const kept = merged.kept
      setDraft(old => ({
        ...old,
        images: mergeAttachments(old.images, kept).items
      }))
    }
    if (merged.dropped) {
      setError("Не более 10 изображений в заметке.")
    } else {
      setError("")
    }
    return merged.kept
  }

  // Ctrl+V / перетаскивание в поле заметки: картинка сохраняется
  // вложением и встаёт в текст в позицию курсора.
  async function insertImageFiles(files: File[]): Promise<string[]> {
    const added = await addImages(files)
    return added.map(imageMarkdown)
  }

  // Ctrl+V сразу после открытия заметки, без клика в текст: общий
  // обработчик страницы. Если вставку уже принял CodeMirror или блок
  // редактора, defaultPrevented не даёт добавить файлы дважды.
  const pasteRef = useRef<(files: File[]) => boolean>(() => false)
  pasteRef.current = files => {
    // Поверх редактора холст или загрузчик: вставка под ними
    // не должна молча менять заметку (и занимать лимит картинок).
    if (ink || uploader) return false
    void insertImageFiles(files).then(snippets => {
      if (snippets.length) {
        editorHandleRef.current?.insertText(snippets.join("\n\n"))
      }
    })
    return true
  }
  useEffect(() => installImagePaste(files => pasteRef.current(files)), [])

  // Восстановление версии из истории. Текущее состояние уйдёт в
  // историю принудительно, поэтому откат можно отменить.
  function restoreVersion(version: Note) {
    markCheckpoint(draftRef.current.id)
    setDraft(old => restoreVersionDraft(old, version))
    setTags(version.tags.join(", "))
    setStatus("dirty")
    setShowHistory(false)
  }

  const statusText =
    status === "saving"
      ? "Сохраняется…"
      : status === "error"
        ? "Ошибка сохранения"
        : status === "dirty"
          ? "Есть несохранённые изменения"
          : savedAt
            ? "Сохранено в " + savedAt.toLocaleTimeString(
              "ru-RU",
              { hour: "2-digit", minute: "2-digit" }
            )
            : "Автосохранение включено"

  const editorContent = (
    <section
      className={"editor" + (inline ? " editor-inline" : "") +
        " color-" + draft.color + (draft.pattern ? " pattern-" + draft.pattern : "")}
      onPaste={e => {
        const all = [...e.clipboardData.files]
        if (!all.length) return
        e.preventDefault()
        // Холст/загрузчик поверх: вставка под ними заметку не меняет.
        if (ink || uploader) return
        const { images, rest } = splitFiles(all)
        if (images.length) void addImages(images)
        if (rest.length) void addFiles(rest)
      }}
      onDragOver={e => e.preventDefault()}
      onDropCapture={e => {
        const all = [...e.dataTransfer.files]
        if (!all.length) return
        if (ink || uploader) {
          // Не даём браузеру открыть файл и унести холст с рисунком.
          e.preventDefault()
          e.stopPropagation()
          return
        }
        const inText = Boolean(
          (e.target as HTMLElement).closest?.(
            ".cm-editor, textarea.editor-body"))
        const route = editorDropRoute(all, inText)
        if (route.rest.length) void addFiles(route.rest)
        if (route.imagesAt === "drop-position") {
          // Картинки идут дальше в текстовый редактор и встают
          // в текст в месте бросания; не-картинки уже во вложениях.
          return
        }
        e.preventDefault()
        e.stopPropagation()
        if (route.imagesAt === "cursor") {
          // Бросили мимо текста: картинка встаёт в позицию курсора,
          // а не только во вложения. В предпросмотре курсора нет —
          // вставка уходит в конец текста.
          void insertImageFiles(route.images).then(snippets => {
            if (!snippets.length) return
            if (editorHandleRef.current) {
              editorHandleRef.current.insertText(snippets.join("\n\n"))
            } else {
              setDraft(old => ({
                ...old,
                body: [old.body, snippets.join("\n\n")]
                  .filter(Boolean).join("\n\n")
              }))
            }
          })
        }
      }}
    >
      <div className="editor-topbar">
        <div className="editor-topbar-left">
          {!inline && (
            <button
              onClick={() => void finish()}
              aria-label="Закрыть"
              title="Закрыть (Esc)"
            >
              <X size={18} />
            </button>
          )}
          {(onBack || onForward) && (
            <div className="editor-nav-arrows">
              <button
                type="button"
                disabled={!canBack}
                title="Назад (Alt+←)"
                aria-label="Назад"
                onClick={() => onBack?.()}
              >
                <ArrowLeft size={15} />
              </button>
              <button
                type="button"
                disabled={!canForward}
                title="Вперёд (Alt+→)"
                aria-label="Вперёд"
                onClick={() => onForward?.()}
              >
                <ArrowRight size={15} />
              </button>
            </div>
          )}
          <span className="editor-status-pill" data-status={status}>
            {statusText}
          </span>
        </div>

        <div className="editor-topbar-actions">
          <button
            onClick={() => update({ pinned: !draft.pinned })}
            title={draft.pinned ? "Открепить" : "Закрепить"}
            aria-label={draft.pinned ? "Открепить" : "Закрепить"}
            className={draft.pinned ? "is-active" : ""}
          >
            <Pin size={16} />
          </button>

          

          

          

          
          

          

          

          

          <button
            type="button"
            className="editor-share-btn"
            title="Поделиться заметкой по ссылке"
            aria-label="Поделиться заметкой"
            onClick={() => setShareOpen(true)}
          >
            <Share2 size={16} />
            Поделиться
          </button>
          {!inline && (
            <button
              className="primary editor-done-btn"
              onClick={() => void finish()}
            >
              <Check size={15} />
              Готово
            </button>
          )}
        </div>
      </div>

      <div className="editor-canvas">
        <div className="images">
          {draft.images.map((image, index) =>
            // Вставленная в текст картинка не повторяется сверху.
            !preview && inlineIds.includes(image.id.toLowerCase()) ? null : (
            <EditorImage
              large={index === 0}
              key={image.id}
              session={session}
              image={image}
              drawDisabled={draft.images.length >= 10}
              onOpen={() => setGalleryIndex(index)}
              onDraw={async () => {
                try {
                  const full = await loadAttachment(session, image)
                  if (!full.data) {
                    throw new Error("Изображение не загружено.")
                  }
                  const blob = new Blob(
                    [Uint8Array.from(
                      atob(full.data),
                      c => c.charCodeAt(0)
                    ) as BlobPart],
                    { type: image.type }
                  )
                  setInkBase(await createImageBitmap(blob))
                  setInk(true)
                } catch (e) {
                  setError(
                    e instanceof Error
                      ? e.message
                      : "Не удалось загрузить изображение для разметки."
                  )
                }
              }}
              onDelete={() => setDraft(old => ({
                ...old,
                images: old.images.filter(
                  i => i.id !== image.id
                )
              }))}
            />
          )
          )}
        </div>

        <input
          className="editor-title"
          // Новая пустая заметка: курсор сразу в заголовке.
          autoFocus={!exists && !draft.title && !draft.body}
          placeholder="Без названия"
          maxLength={300}
          value={draft.title}
          onChange={e => update({ title: e.target.value })}
        />

        <div className="editor-props">
          <span className="editor-prop">
            <Clock size={13} />
            {formatNoteDateTime(draft.created, new Date(), false)}
          </span>
          {draft.updated > 0 && Math.abs(draft.updated - draft.created) >= 60_000 && (
            <span className="editor-prop">
              Изм. {formatNoteDateTime(draft.updated, new Date(), true)}
            </span>
          )}
          <ReminderField note={draft} onChange={remindAt => update({ remindAt })} />
          <label className="editor-prop editor-prop-input">
            <Folder size={13} />
            <input
              list="muninn-folders-list"
              placeholder="Входящие"
              maxLength={100}
              value={draft.folder}
              onChange={e => update({ folder: e.target.value })}
            />
          </label>
          <datalist id="muninn-folders-list">
            {[...new Set(["Входящие", ...allFolders])].map(f => (
              <option key={f} value={f} />
            ))}
          </datalist>
          
        </div>

        <details className="editor-properties">
          <summary>
            Свойства
            {Object.keys(parseProperties(draft.body).values).length
              ? ` (${Object.keys(parseProperties(draft.body).values).length})`
              : ""}
          </summary>
          {Object.entries(parseProperties(draft.body).values).map(
            ([key, value]) => (
              <div className="editor-property-row" key={key}>
                <input
                  className="editor-property-key"
                  aria-label="Имя свойства"
                  defaultValue={key}
                  onBlur={e => {
                    const nextKey = e.target.value.trim()
                    if (!nextKey || nextKey === key) return
                    update({ body: setProperty(
                      setProperty(draft.body, key, null), nextKey, value) })
                  }}
                />
                <input
                  aria-label={`Значение свойства ${key}`}
                  defaultValue={propertyText(value)}
                  onBlur={e => {
                    const next = e.target.value.trim()
                    if (next === propertyText(value)) return
                    update({ body: setProperty(
                      draft.body, key,
                      next.includes(",")
                        ? next.split(",").map(v => v.trim()).filter(Boolean)
                        : next || null) })
                  }}
                />
                <button
                  type="button"
                  aria-label={`Удалить свойство ${key}`}
                  onClick={() =>
                    update({ body: setProperty(draft.body, key, null) })}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          <div className="editor-property-row">
            <input
              className="editor-property-key"
              placeholder="статус"
              aria-label="Новое свойство"
              value={newPropKey}
              onChange={e => setNewPropKey(e.target.value)}
            />
            <input
              placeholder="значение"
              aria-label="Значение нового свойства"
              value={newPropValue}
              onChange={e => setNewPropValue(e.target.value)}
            />
            <button
              type="button"
              disabled={!newPropKey.trim()}
              onClick={() => {
                update({ body: setProperty(
                  draft.body, newPropKey.trim(),
                  newPropValue.trim() || "—") })
                setNewPropKey("")
                setNewPropValue("")
              }}
            >
              Добавить
            </button>
          </div>
        </details>

        {(draft.files?.length ?? 0) > 0 && (
          <div className="editor-files">
            {(draft.files ?? []).map(f => (
              <div key={f.id} className="editor-file-chip">
                <Paperclip size={13} className="muted" />
                <button
                  type="button"
                  className="editor-file-name"
                  disabled={downloadingFileId === f.id}
                  title={`Скачать ${f.name}`}
                  onClick={() => void downloadAttachedFile(f)}
                >
                  {f.name}
                  <Download size={12} />
                </button>
                <small className="muted">
                  {f.size / 1024 >= 1024
                    ? `${(f.size / (1024 * 1024)).toFixed(1)} МиБ`
                    : `${Math.max(1, Math.round(f.size / 1024))} КиБ`}
                </small>
                <button
                  type="button"
                  className="editor-file-del"
                  title="Удалить вложение"
                  aria-label="Удалить вложение"
                  onClick={() =>
                    update({
                      files: (draft.files ?? []).filter(x => x.id !== f.id)
                    })
                  }
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="editor-tags-row">
          <TagInput
            value={parseTags(tags)}
            suggestions={allTags}
            onChange={next => setTags(next.join(", "))}
          />
        </div>

        {preview ? (
          <article className="markdown">
            <ReactMarkdown
              remarkPlugins={[
                remarkGfm,
                remarkHighlight,
                remarkWikiLinks,
                remarkCallouts
              ]}
              skipHtml
              urlTransform={muninnUrlTransform}
              components={{
                img: ({ src, alt }) => {
                  const id = imageIdFromSrc(src)
                  if (!id) {
                    return (
                      <span>
                        [Внешнее изображение отключено: {alt}]
                      </span>
                    )
                  }
                  const index = draft.images.findIndex(
                    image => image.id.toLowerCase() === id)
                  if (index < 0) {
                    return (
                      <span className="muted">
                        [Изображение удалено: {alt}]
                      </span>
                    )
                  }
                  return (
                    <InlineImage
                      session={session}
                      image={draft.images[index]}
                      onOpen={() => setGalleryIndex(index)}
                    />
                  )
                },

                a: ({ href, children }) => {
                  const wikiTitle = wikiTitleFromHref(href)
                  if (wikiTitle) {
                    const count =
                      linkIndex.byTitle.get(
                        normalizeTitle(wikiTitle)
                      )?.length ?? 0
                    return (
                      <a
                        href="#"
                        className={
                          "muninn-wiki" +
                          (!count
                            ? " muninn-wiki-missing"
                            : count > 1
                              ? " muninn-wiki-duplicate"
                              : "")
                        }
                        title={!count
                          ? "Заметки пока нет — клик предложит создать"
                          : count > 1
                            ? `${count} заметок с этим заголовком · откроется последняя изменённая`
                            : "Открыть заметку"}
                        onClick={e => {
                          e.preventDefault()
                          void followLink(wikiTitle)
                        }}
                      >
                        {children}
                      </a>
                    )
                  }
                  return href && /^https?:\/\//i.test(href)
                    ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {children}
                      </a>
                    )
                    : <span>{children}</span>
                }
              }}
            >
              {draft.body}
            </ReactMarkdown>
          </article>
        ) : (
          <>
          <FormattingToolbar
            handleRef={editorHandleRef}
            imagesFull={draft.images.length >= 10}
            onDraw={() => { setInkBase(undefined); setInk(true) }}
            onImage={() => setUploader(true)}
          />
          {showOutline && (
            <nav className="outline" aria-label="Структура">
              {outline.length
                ? outline.map((item, index) => (
                    <button
                      key={index}
                      type="button"
                      style={{
                        paddingLeft:
                          10 + (item.level - 1) * 16
                      }}
                      onClick={() =>
                        editorHandleRef.current?.jump(item.offset)
                      }
                    >
                      {item.text}
                    </button>
                  ))
                : (
                  <small className="muted">
                    Заголовков пока нет: строка с # в начале
                    станет заголовком
                  </small>
                )}
            </nav>
          )}
          <MarkdownEditor
            value={draft.body}
            onChange={body => update({ body })}
            titles={linkIndex.byTitle}
            onFollowLink={title => void followLink(title)}
            lineNumbers={editorSettings.lineNumbers}
            fontSize={editorSettings.fontSize}
            handleRef={editorHandleRef}
            onImageFiles={insertImageFiles}
            images={inlineImages}
            onOpenImage={idx => setGalleryIndex(idx)}
          />
          </>
        )}

        <LinkPreviews links={noteLinks(draft.body, 10)} />

        <WikiHover notes={notes} />

        {mentions.length > 0 && (
          <section className="backlinks">
            <strong>Упоминания без ссылки: {mentions.length}</strong>
            {mentions.slice(0, 10).map(other => (
              <div className="row wrap" key={other.id}>
                <button type="button" onClick={() => onOpenNote(other)}>
                  {other.title || "Без названия"}
                </button>
                <button type="button" onClick={() => void save({
                  ...other,
                  body: linkMention(other.body, draft.title.trim()),
                  updated: Date.now()
                }).catch(e => setError(
                  e instanceof Error ? e.message : "Ошибка сохранения."
                ))}>
                  Связать
                </button>
              </div>
            ))}
          </section>
        )}

        {(backlinks.length > 0 || outgoingCount > 0 ||
          duplicateCount > 1) && (
          <section className="backlinks">
            <div className="row wrap">
              <strong>Ссылки</strong>
              <small className="muted">
                исходящих: {outgoingCount} · сюда ссылаются:{" "}
                {backlinks.length}
              </small>
            </div>
            {duplicateCount > 1 && (
              <p className="muted">
                Заметок с заголовком «{draft.title}»:{" "}
                {duplicateCount}. Ссылки [[{draft.title}]]
                открывают последнюю изменённую.
              </p>
            )}
            {backlinks.map(({ note: source, context }) => (
              <button
                key={source.id}
                type="button"
                className="backlink"
                onClick={() => void navigate(source)}
              >
                <strong>{noteTitle(source)}</strong>
                <small>{context}</small>
              </button>
            ))}
          </section>
        )}

        {showGraph && exists && (
          <section className="local-graph">
            <strong>Связи заметки</strong>
            <Graph
              notes={notes}
              root={draft.id}
              templates={false}
              open={id => {
                const target = notes.find(n => n.id === id)
                if (target) void navigate(target)
              }}
            />
          </section>
        )}
        {showGraph && !exists && (
          <p className="muted">
            Граф появится после первого сохранения заметки.
          </p>
        )}

        {showHistory && (
          <HistoryPanel
            session={session}
            current={draft}
            entries={session.v2?.history?.[draft.id] ?? []}
            onRestore={restoreVersion}
            onClose={() => setShowHistory(false)}
          />
        )}


        {error && <p className="error">{error}</p>}

        <div className="editor-footer">
          <button
            type="button"
            className="file-button"
            disabled={imgBusy || draft.images.length >= 10}
            onClick={() => setUploader(true)}
          >
            <ImagePlus size={15} />
            Изображение
          </button>

          <small className="muted">
            {draft.body.length} симв. · Ctrl+S
          </small>
          <div className="editor-color-dots" role="group" aria-label="Цвет заметки">
            {(
              [
                ["default", "Без цвета"],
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
                  "color-dot-btn dot-" + c + (draft.color === c ? " active" : "")
                }
                onClick={() => update({ color: c })}
              />
            ))}
          </div>
          <select
            aria-label="Рисунок фона"
            title="Рисунок фона"
            value={draft.pattern ?? ""}
            onChange={e => update({
              pattern: (e.target.value || undefined) as Note["pattern"]
            })}
          >
            <option value="">Без рисунка</option>
            <option value="dots">Точки</option>
            <option value="lines">Линейка</option>
            <option value="grid">Клетка</option>
            <option value="diagonal">Штриховка</option>
            <option value="waves">Круги</option>
          </select>
          <details className="editor-more">
            <summary aria-label="Ещё действия" title="Ещё">⋯</summary>
            <div className="editor-more-menu">
              {!preview && (
            <button
              onClick={() => setShowOutline(!showOutline)}
              title="Оглавление"
              aria-label="Оглавление"
              className={showOutline ? "is-active" : ""}
            >
              <ListTree size={16} />
            </button>
          )}
              {exists && (
            <button
              onClick={() => setShowHistory(true)}
              title="История версий"
              aria-label="История версий"
            >
              <History size={16} />
            </button>
          )}
              <button
            onClick={() => setShowGraph(!showGraph)}
            title="Локальный граф связей"
            aria-label="Локальный граф связей"
            className={showGraph ? "is-active" : ""}
          >
            <Waypoints size={16} />
          </button>
              <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Прикрепить файл (PDF, документ, архив до 10 МиБ)"
            aria-label="Прикрепить файл"
          >
            <Paperclip size={16} />
          </button>
              <input
            ref={fileInputRef}
            type="file"
            hidden
            multiple
            onChange={e => {
              void addFiles(e.target.files)
              e.target.value = ""
            }}
          />
              <button
            onClick={() => setPreview(!preview)}
            title={preview ? "Режим редактирования" : "Предпросмотр Markdown"}
            aria-label={preview ? "Редактировать" : "Предпросмотр"}
            className={preview ? "is-active" : ""}
          >
            {preview ? <Pencil size={16} /> : <Eye size={16} />}
          </button>
              {exists && !draft.deleted && (
            <button
              onClick={() => update({ archived: !draft.archived })}
              title={draft.archived ? "Вернуть из архива" : "В архив"}
              aria-label={draft.archived ? "Вернуть из архива" : "В архив"}
              className={draft.archived ? "is-active" : ""}
            >
              {draft.archived ? <RotateCcw size={16} /> : <Archive size={16} />}
            </button>
          )}
              {exists && (
            draft.deleted ? (
              <>
                <button
                  onClick={() => update({ deleted: false })}
                  title="Восстановить из корзины"
                >
                  <RotateCcw size={16} />
                </button>
                {onDeleteForever && (
                  <button
                    className="danger"
                    title="Удалить навсегда"
                    onClick={() => {
                      void confirmDialog({
                        title: "Удалить безвозвратно",
                        message: "Удалить заметку безвозвратно? Восстановить её будет нельзя.",
                        confirmLabel: "Удалить навсегда",
                        danger: true
                      }).then(ok => {
                        if (ok) onDeleteForever(draft.id)
                      })
                    }}
                  >
                    <Trash2 size={16} />
                  </button>
                )}
              </>
            ) : (
              <button
                onClick={() => {
                  update({ deleted: true })
                  if (!inline) void finish()
                }}
                title="В корзину"
                aria-label="В корзину"
              >
                <Trash2 size={16} />
              </button>
            )
          )}
            </div>
          </details>
        </div>
      </div>

        {galleryIndex !== null && (
          <Gallery
            session={session}
            images={inlineImages}
            index={galleryIndex}
            close={() => setGalleryIndex(null)}
          />
        )}

        {ink && (
          <InkEditor
            baseImage={inkBase}
            onClose={() => setInk(false)}
            onSave={async (_doc, preview) => {
              const file = new File([preview], "drawing.png",
                { type: "image/png" })
              const added = await addImage(file)
              if (!added.length) {
                // Холст остаётся открытым с рисунком: InkEditor
                // покажет эту ошибку и не закроется как успешный.
                throw new Error(
                  "Рисунок не добавлен: в заметке уже 10 изображений " +
                  "или картинку не удалось обработать. Рисунок остался " +
                  "на холсте.")
              }
              setInk(false)
            }}
          />
        )}

        {shareOpen && (
          <ShareDialog
            note={normalized(draft, tags)}
            session={session}
            onClose={() => setShareOpen(false)}
          />
        )}

        {uploader && (
          <ImageUploader
            availableSlots={10 - draft.images.length}
            onClose={() => setUploader(false)}
            onConfirm={async images => {
              const added = await addProcessed(images)
              if (!added.length) {
                throw new Error(
                  "Изображения не добавлены: в заметке уже " +
                  "10 изображений.")
              }
              setUploader(false)
            }}
          />
        )}
    </section>
  )

  return inline ? editorContent : (
    <div
      className="overlay"
      onMouseDown={event => {
        // Только щелчок по самому фону: выделение мышью не закрывает.
        if (event.target === event.currentTarget && event.button === 0) {
          void finish()
        }
      }}
    >
      {editorContent}
    </div>
  )
}


function EditorImage({
  session,
  image,
  onOpen,
  onDraw,
  onDelete,
  large,
  drawDisabled = false
}: {
  large: boolean
  session: Session
  image: ImageData
  onOpen: () => void
  onDraw: () => Promise<void>
  onDelete: () => void
  drawDisabled?: boolean
}) {
  // Полный размер догружается при открытии заметки; до этого
  // видна миниатюра и индикатор загрузки.
  const result = useFullImage(session, image)
  const size = image.size
    ?? result.full?.size
    ?? (image.data ? base64PayloadBytes(image.data) : 0)

  return (
    <div className={large ? "image-wrap is-large" : "image-wrap"}>
      <button
        type="button"
        className="image-open"
        title="Открыть изображение"
        onClick={onOpen}
      >
        {large && result.full?.data
          ? <img
              onLoad={e => e.currentTarget.classList.toggle(
                "is-small", e.currentTarget.naturalWidth < 400)}
              src={`data:${image.type};base64,${result.full.data}`}
              alt={image.name}
            />
          : <Thumb image={image} />}
      </button>

      <LoadProgress result={result} />

      <button
        type="button"
        className="image-draw"
        title={drawDisabled
          ? "Не более 10 изображений в заметке: удалите лишнее, чтобы разметить"
          : "Разметить"}
        disabled={drawDisabled}
        onClick={() => void onDraw()}
      >✎</button>
      <small className="image-size">
        {formatBytes(size)}
      </small>
      <button
        type="button"
        className="image-delete"
        aria-label="Убрать изображение" title="Убрать изображение"
        onClick={onDelete}
      >
        <X size={15} />
      </button>
    </div>
  )
}

function InlineImage({
  session,
  image,
  onOpen
}: {
  session: Session
  image: ImageData
  onOpen: () => void
}) {
  // До загрузки оригинала видна миниатюра; потом — полный размер.
  const result = useFullImage(session, image)
  const full = result.full

  return (
    <button
      type="button"
      className="inline-image"
      title="Открыть изображение"
      onClick={onOpen}
    >
      {full?.data
        ? <img
            alt={image.name}
            src={`data:${full.type};base64,${full.data}`}
          />
        : <Thumb image={image} />}
    </button>
  )
}
