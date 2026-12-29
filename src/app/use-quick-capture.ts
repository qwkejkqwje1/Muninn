import { placeForView } from "../core/navigation"
import { useState, useRef, useEffect } from "react"
import { base64 } from "../core/crypto"
import { imageMarkdown } from "../core/editor/inline-images"
import { getImageQuality, processImage } from "../core/image-processing"
import {
  newNote, type FileAttachment, type ImageData
} from "../core/models"
import { allFolderPaths } from "../core/organization/folder-ops"
import { installFileDrop, installImagePaste } from "../core/paste"
import { buildCapture } from "../core/quick-parse"
import {
  appendClipText, CLIP_CHANNEL, parseClipHash, type ClipParts
} from "../core/clip"
import { createThumbnailSafe } from "../core/thumbnails"
import { setUnsavedQuickInput } from "../core/update-policy"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"
import { useNavigation } from "./use-navigation"
import { useToast } from "./use-toast"

// Быстрый ввод: поле, «Поделиться» из других приложений, вставка картинок.
type Deps =
  Pick<ReturnType<typeof useNavigation>,
    "setPage" | "folder"> &
  Pick<ReturnType<typeof useVaultStore>,
    "vault" | "put" | "setError" | "busy" | "run"> &
  Pick<ReturnType<typeof useToast>,
    "setToast"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "editor">

export function useQuickCapture({
  setPage, folder, vault, put, setError, setToast, editor, run
}: Deps) {
  const [quick, setQuick] = useState("")
  // 1.0.24: брошенные файлы не сохраняются сразу заметкой, а
  // ждут в поле быстрого ввода чипами: можно дописать текст и
  // сохранить всё одной заметкой (Enter или кнопка +).
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([])
  const removePendingFile = (id: string) =>
    setPendingFiles(list => list.filter(f => f.id !== id))

  // Несохранённый текст быстрого ввода (вручную или от клиппера)
  // запрещает автообновление вкладки: перезагрузка стёрла бы его.
  useEffect(() => {
    setUnsavedQuickInput(quick.trim().length > 0)
  }, [quick])
  useEffect(() => () => setUnsavedQuickInput(false), [])

  const shareHandled = useRef(false)

  useEffect(() => {
    const accept = (clip: ClipParts) => {
      const parts = [clip.title, clip.text, clip.url]
        .filter(v => v.trim())
      if (!parts.length) return
      setQuick(current => appendClipText(current, [...new Set(parts)].join("\n")))
      setPage("home")
    }

    if (!shareHandled.current) {
      shareHandled.current = true
      // Клиппер: вырезка во фрагменте #clip=… (на сервер не уходит).
      const clip = parseClipHash(location.hash)
      if (clip) {
        history.replaceState(null, "", location.pathname)
        accept(clip)
      } else {
        // Android «Поделиться»: share-target шлёт query-параметры.
        const params = new URLSearchParams(location.search)
        const parts = [
          params.get("title"),
          params.get("text"),
          params.get("url")
        ].filter((v): v is string => Boolean(v?.trim()))
        if (parts.length) {
          history.replaceState(null, "", location.pathname)
          setQuick(current => appendClipText(current, [...new Set(parts)].join("\n")))
          setPage("home")
        }
      }
    }

    // Клиппер из новой вкладки при уже открытом Muninn: принимаем
    // вырезку и подтверждаем, чтобы та вкладка закрылась сама.
    if (typeof BroadcastChannel === "undefined") return
    const channel = new BroadcastChannel(CLIP_CHANNEL)
    channel.onmessage = event => {
      const data = event.data as
        { type?: string; id?: string; parts?: ClipParts }
      if (data?.type !== "clip" || !data.parts) return
      accept(data.parts)
      channel.postMessage({ type: "clip-ack", id: data.id })
    }
    return () => channel.close()
  }, [setPage])

  const place = placeForView(folder, vault.notes, vault.folders)
  const activeFolder = place.folder

  async function addQuick(mode: "note" | "task" | "checklist" = "note") {
    if (!quick.trim() && !pendingFiles.length) return
    if (!quick.trim() && pendingFiles.length) {
      const n = newNote("")
      n.title = pendingFiles.length === 1
        ? pendingFiles[0].name
        : `Файлы (${pendingFiles.length})`
      n.folder = activeFolder
      n.tags = [...place.tags]
      n.files = pendingFiles
      setPendingFiles([])
      await put(n)
      setToast({ text: "Файл сохранён в новую заметку", note: n })
      return
    }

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
    if (!capture.folder) n.tags = [...new Set([...n.tags, ...place.tags])]
    if (pendingFiles.length) n.files = pendingFiles

    setQuick("")
    setPendingFiles([])
    await put(n)
  }

  async function addQuickImages(files: FileList | File[]) {
    const images: ImageData[] = []
    for (const file of [...files].slice(0, 10)) {
      try {
        const img = await processImage(file, {
          quality: getImageQuality(),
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
    n.folder = capture?.folder || activeFolder
    if (!capture?.folder) n.tags = [...place.tags]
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

  // Ctrl+V и перетаскивание картинок в любом месте страницы, пока не
  // открыта заметка (там их принимает редактор): создаётся новая
  // заметка с картинкой, без предварительного клика.
  const dropRef = useRef<(files: File[]) => boolean>(() => false)
  dropRef.current = files => {
    // Открыта заметка: картинку примет её редактор.
    if (editor || !files.length) return false
    run(addQuickImages(files))
    return true
  }
  useEffect(
    () => installImagePaste(files => dropRef.current(files)),
    []
  )

  // 1.0.20: файл, брошенный на главный экран, становится новой
  // заметкой с вложением. В открытом редакторе файл принимает
  // сам редактор во вложения текущей заметки.
  const fileDropRef = useRef<(files: File[]) => boolean>(() => false)
  fileDropRef.current = files => {
    if (editor || !files.length) return false
    // 1.0.23: без проверки busy — put идёт через очередь записи,
    // файл во время синхронизации не пропадает молча.
    run(addQuickFiles(files))
    return true
  }
  useEffect(
    () => installFileDrop(files => fileDropRef.current(files)),
    []
  )

  async function addQuickFiles(files: File[]) {
    if (files.length > 10) {
      setError("В одну заметку помещается не более 10 файлов: " +
        "взяты первые 10.")
    }
    const images = files.filter(f => f.type.startsWith("image/"))
    const rest = files.filter(f => !f.type.startsWith("image/"))
    if (images.length && rest.length) {
      await addQuickImages(images)
      await addQuickFiles(rest)
      return
    }
    if (images.length) {
      await addQuickImages(images)
      return
    }
    const attachments: FileAttachment[] = []
    for (const file of files.slice(0, 10)) {
      if (file.size > 10 * 1024 * 1024) {
        setError(`Файл «${file.name}» больше 10 МиБ.`)
        continue
      }
      const bytes = new Uint8Array(await file.arrayBuffer())
      attachments.push({
        id: crypto.randomUUID(),
        name: file.name.slice(0, 255),
        type: file.type || "application/octet-stream",
        size: bytes.length,
        data: base64(bytes)
      })
    }
    if (!attachments.length) return
    setPendingFiles(list =>
      [...list, ...attachments].slice(0, 10))
    setPage("home")
    setToast({
      text: "Файл добавлен к быстрой заметке: напишите текст " +
        "и нажмите Enter, или Enter сразу для сохранения файла"
    })
  }

  return {
    quick,
    setQuick,
    pendingFiles,
    removePendingFile,
    activeFolder,
    addQuick,
    addQuickImages,
    pasteFromClipboard
  }
}
