import { useEffect, useRef, useState } from "react"
import {
  CheckSquare,
  ImagePlus,
  Pin,
  Plus,
  X
} from "lucide-react"
import { getImageQuality, processImage } from "../core/image-processing"
import { createThumbnailSafe } from "../core/thumbnails"
import { base64 } from "../core/crypto"
import { newNote, type ImageData, type Note } from "../core/models"

const COLORS: readonly [Note["color"], string][] = [
  ["default", "Без цвета"],
  ["amber", "Янтарный"],
  ["green", "Зелёный"],
  ["blue", "Синий"],
  ["violet", "Фиолетовый"],
  ["rose", "Розовый"]
]

interface QuickComposerProps {
  defaultFolder: string
  defaultTag?: string
  onSave: (note: Note) => void
  onOpenFullEditor: () => void
}

export default function QuickComposer({
  defaultFolder,
  defaultTag,
  onSave,
  onOpenFullEditor
}: QuickComposerProps) {
  const [expanded, setExpanded] = useState(false)
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [checklistMode, setChecklistMode] = useState(false)
  const [items, setItems] = useState<{ text: string; done: boolean }[]>([
    { text: "", done: false }
  ])
  const [color, setColor] = useState<Note["color"]>("default")
  const [pinned, setPinned] = useState(false)
  const [tagsText, setTagsText] = useState("")
  const [images, setImages] = useState<ImageData[]>([])
  const [imgBusy, setImgBusy] = useState(false)
  const [imgError, setImgError] = useState("")

  const rootRef = useRef<HTMLDivElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const bodyRef = useRef<HTMLTextAreaElement | null>(null)

  const hasContent =
    Boolean(title.trim()) ||
    Boolean(body.trim()) ||
    images.length > 0 ||
    (checklistMode && items.some(it => it.text.trim()))

  // Постоянный id черновика: фоновое сохранение и закрытие
  // обновляют одну и ту же заметку, а не плодят копии.
  const draftId = useRef<string | null>(null)

  function reset() {
    draftId.current = null
    setTitle("")
    setBody("")
    setChecklistMode(false)
    setItems([{ text: "", done: false }])
    setColor("default")
    setPinned(false)
    setTagsText("")
    setImages([])
    setImgError("")
    setExpanded(false)
  }

  function submit(close = true) {
    if (!hasContent) {
      setExpanded(false)
      return
    }
    const finalBody = checklistMode
      ? items
          .map(it => it.text.replace(/\r?\n+/g, " ").trim())
          .filter(Boolean)
          .map((txt, idx) => `- [${items[idx]?.done ? "x" : " "}] ${txt}`)
          .join("\n")
      : body.trim()

    const n = newNote(finalBody)
    n.title = title.trim()
    n.folder = defaultFolder || "Входящие"
    n.color = color
    n.pinned = pinned
    n.images = images
    n.id = draftId.current ??= n.id

    const parsedTags = tagsText
      .split(/[,\s]+/)
      .map(t => t.replace(/^#+/, "").trim())
      .filter(Boolean)
    if (defaultTag && !parsedTags.includes(defaultTag)) {
      parsedTags.push(defaultTag)
    }
    // Также вытягиваем #теги из текста
    for (const m of finalBody.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)) {
      if (m[1] && !parsedTags.includes(m[1])) parsedTags.push(m[1])
    }
    n.tags = [...new Set(parsedTags)].slice(0, 50)

    onSave(n)
    if (close) reset()
  }

  async function attachFiles(files: File[]) {
    const imgs = files.filter(f => f.type.startsWith("image/"))
    if (!imgs.length) return
    setExpanded(true)
    setImgBusy(true)
    setImgError("")
    try {
      const added: ImageData[] = []
      for (const raw of imgs) {
        if (images.length + added.length >= 10) {
          setImgError("Не более 10 изображений в одной заметке.")
          break
        }
        const processed = await processImage(raw, {
          quality: getImageQuality(),
          maxOutputBytes: 2 * 1024 * 1024
        })
        const image: ImageData = {
          id: crypto.randomUUID(),
          name: (raw.name || "pasted-image.png").slice(0, 255),
          type: processed.mime,
          data: base64(new Uint8Array(await processed.blob.arrayBuffer())),
          size: processed.storedBytes
        }
        const thumb = await createThumbnailSafe(image)
        if (thumb) {
          image.thumb = thumb
          image.thumbType = "image/webp"
        }
        added.push(image)
      }
      if (added.length) {
        setImages(prev => [...prev, ...added])
      }
    } catch (e) {
      setImgError(e instanceof Error ? e.message : "Не удалось вставить картинку.")
    } finally {
      setImgBusy(false)
    }
  }

  function handlePaste(e: React.ClipboardEvent) {
    const files: File[] = []
    for (const item of Array.from(e.clipboardData?.items ?? [])) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length) {
      e.preventDefault()
      void attachFiles(files)
    }
  }

  // Закрытие (с автосохранением, если есть контент) по клику вне карточки
  useEffect(() => {
    if (!expanded) return
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        submit()
      }
    }
    document.addEventListener("pointerdown", onPointerDown)
    return () => document.removeEventListener("pointerdown", onPointerDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, title, body, checklistMode, items, color, pinned, tagsText, images])

  // Свернули или закрывают приложение: сохраняем, не закрывая форму.
  useEffect(() => {
    if (!expanded) return
    const flush = () => {
      if (document.visibilityState === "hidden" && hasContent) submit(false)
    }
    document.addEventListener("visibilitychange", flush)
    return () => document.removeEventListener("visibilitychange", flush)
  })

  if (!expanded) {
    return (
      <div
        ref={rootRef}
        className="keep-composer is-collapsed"
        onPaste={handlePaste}
      >
        <input
          type="text"
          className="keep-composer-trigger"
          placeholder="Заметка… (кликните или вставьте фото через Ctrl+V)"
          readOnly
          onFocus={() => {
            setExpanded(true)
            setTimeout(() => bodyRef.current?.focus(), 0)
          }}
          onClick={() => {
            setExpanded(true)
            setTimeout(() => bodyRef.current?.focus(), 0)
          }}
        />
        <div className="keep-composer-collapsed-actions">
          <button
            type="button"
            title="Создать список (чеклист)"
            aria-label="Создать чеклист"
            onClick={() => {
              setChecklistMode(true)
              setExpanded(true)
            }}
          >
            <CheckSquare size={17} />
          </button>
          <button
            type="button"
            title="Добавить картинку"
            aria-label="Добавить картинку"
            onClick={() => {
              setExpanded(true)
              fileRef.current?.click()
            }}
          >
            <ImagePlus size={17} />
          </button>
          <button
            type="button"
            title="Полный редактор"
            aria-label="Полный редактор"
            onClick={onOpenFullEditor}
          >
            <Plus size={17} />
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={e => {
            void attachFiles(Array.from(e.target.files ?? []))
            e.target.value = ""
          }}
        />
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className={"keep-composer is-expanded color-" + color}
      onPaste={handlePaste}
      onKeyDown={e => {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault()
          submit()
        } else if (e.key === "Escape") {
          e.preventDefault()
          submit()
        }
      }}
    >
      {images.length > 0 && (
        <div className="keep-composer-images">
          {images.map(img => (
            <div key={img.id} className="keep-composer-thumb">
              <img
                src={`data:${img.thumbType ?? img.type};base64,${img.thumb ?? img.data}`}
                alt={img.name}
              />
              <button
                type="button"
                className="keep-composer-thumb-del"
                title="Убрать картинку"
                aria-label="Убрать картинку"
                onClick={() => setImages(prev => prev.filter(x => x.id !== img.id))}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="keep-composer-head">
        <input
          type="text"
          className="keep-composer-title"
          placeholder="Заголовок"
          value={title}
          onChange={e => setTitle(e.target.value)}
        />
        <button
          type="button"
          className={pinned ? "accent" : "muted"}
          title={pinned ? "Открепить" : "Закрепить"}
          aria-label="Закрепить"
          onClick={() => setPinned(v => !v)}
        >
          <Pin size={16} />
        </button>
      </div>

      {checklistMode ? (
        <div className="keep-composer-checklist">
          {items.map((it, idx) => (
            <div key={idx} className="keep-composer-check-row">
              <input
                type="checkbox"
                checked={it.done}
                onChange={() =>
                  setItems(prev =>
                    prev.map((row, i) =>
                      i === idx ? { ...row, done: !row.done } : row
                    )
                  )
                }
              />
              <input
                type="text"
                placeholder="Пункт списка…"
                value={it.text}
                autoFocus={idx === items.length - 1}
                onChange={e =>
                  setItems(prev =>
                    prev.map((row, i) =>
                      i === idx ? { ...row, text: e.target.value } : row
                    )
                  )
                }
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
                    e.preventDefault()
                    setItems(prev => [
                      ...prev.slice(0, idx + 1),
                      { text: "", done: false },
                      ...prev.slice(idx + 1)
                    ])
                  } else if (e.key === "Backspace" && !it.text && items.length > 1) {
                    e.preventDefault()
                    setItems(prev => prev.filter((_, i) => i !== idx))
                  }
                }}
              />
              {items.length > 1 && (
                <button
                  type="button"
                  className="muted"
                  onClick={() => setItems(prev => prev.filter((_, i) => i !== idx))}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            className="keep-composer-add-item"
            onClick={() => setItems(prev => [...prev, { text: "", done: false }])}
          >
            <Plus size={14} /> Добавить пункт
          </button>
        </div>
      ) : (
        <textarea
          ref={bodyRef}
          className="keep-composer-body"
          rows={3}
          placeholder="Текст заметки… (Ctrl+V вставит картинку из буфера)"
          value={body}
          onChange={e => setBody(e.target.value)}
        />
      )}

      {imgError && <small className="danger-text">{imgError}</small>}
      {imgBusy && <small className="muted">Обработка изображения…</small>}

      <div className="keep-composer-footer">
        <div className="keep-composer-tools">
          <button
            type="button"
            title="Вставить картинку"
            aria-label="Вставить картинку"
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlus size={16} />
          </button>
          <button
            type="button"
            className={checklistMode ? "is-active" : ""}
            title={checklistMode ? "Обычный текст" : "Режим чеклиста"}
            aria-label="Режим чеклиста"
            onClick={() => setChecklistMode(v => !v)}
          >
            <CheckSquare size={16} />
          </button>
          <div className="keep-composer-colors" role="group" aria-label="Цвет заметки">
            {COLORS.map(([c, label]) => (
              <button
                key={c}
                type="button"
                title={label}
                aria-label={label}
                className={"color-dot-btn dot-" + c + (color === c ? " active" : "")}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
          <input
            type="text"
            className="keep-composer-tags"
            placeholder="#теги"
            value={tagsText}
            onChange={e => setTagsText(e.target.value)}
          />
        </div>

        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="muted" onClick={reset}>
            Отмена
          </button>
          <button
            type="button"
            className="primary"
            disabled={!hasContent || imgBusy}
            onClick={() => submit()}
          >
            Готово
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={e => {
          void attachFiles(Array.from(e.target.files ?? []))
          e.target.value = ""
        }}
      />
    </div>
  )
}
