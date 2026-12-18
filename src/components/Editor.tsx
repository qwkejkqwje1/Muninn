import {
  useCallback,
  useEffect,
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
  Pencil
} from "lucide-react"

import {
  type Note,
  type ImageData
} from "../core/models"

import { base64 } from "../core/crypto"
import { processImage, type ProcessedImage } from "../core/image-processing"
import { formatBytes, base64PayloadBytes } from "../core/storage-usage"
import { ImageUploader } from "./ImageUploader"
import { InkEditor } from "./ink/InkEditor"
import { FormattingToolbar } from "./editor/FormattingToolbar"
import { TagInput } from "./organization/TagInput"
import { extractHashtags } from "../core/organization/tags"
import { remarkHighlight } from "../core/editor/remark-highlight"

interface Props {
  note: Note
  exists: boolean
  close: () => void
  save: (n: Note) => Promise<void>
  allTags?: string[]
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
  return {
    ...draft,
    folder: draft.folder.trim() || "Входящие",
    tags: [...new Set([
      ...parseTags(tags),
      ...extractHashtags(draft.body)
    ])]
  }
}

function snapshot(n: Note): string {
  return JSON.stringify({ ...n, updated: 0 })
}

function isEmpty(n: Note): boolean {
  return !n.title.trim()
    && !n.body.trim()
    && n.images.length === 0
}

export default function Editor({
  note,
  exists,
  close,
  save,
  allTags = []
}: Props) {
  const [draft, setDraft] = useState<Note>(note)
  const [tags, setTags] = useState(note.tags.join(", "))
  const [preview, setPreview] = useState(false)
  const [imgBusy, setImgBusy] = useState(false)
  const [uploader, setUploader] = useState(false)
  const [ink, setInk] = useState(false)
  const [inkBase, setInkBase] = useState<ImageBitmap | undefined>()
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<Status>("saved")
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [error, setError] = useState("")

  const draftRef = useRef(draft)
  const tagsRef = useRef(tags)
  const existsRef = useRef(exists)
  const savingRef = useRef(false)
  const queuedRef = useRef(false)
  const savedSnapshotRef = useRef(
    snapshot(normalized(note, note.tags.join(", ")))
  )

  draftRef.current = draft
  tagsRef.current = tags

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
          await save({ ...current, updated: Date.now() })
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
  }, [save])

  useEffect(() => {
    const current = normalized(draft, tags)

    if (snapshot(current) === savedSnapshotRef.current) {
      return
    }

    setStatus("dirty")

    const timer = window.setTimeout(() => {
      void persist()
    }, 700)

    return () => window.clearTimeout(timer)
  }, [draft, tags, persist])

  const finish = useCallback(async () => {
    const ok = await persist()

    if (ok) {
      close()
      return
    }

    if (confirm(
      "Не удалось сохранить изменения. " +
      "Закрыть редактор и потерять их?"
    )) {
      close()
    }
  }, [persist, close])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") {
        e.preventDefault()
        void persist()
      }

      if (e.key === "Escape") {
        e.preventDefault()
        void finish()
      }
    }

    window.addEventListener("keydown", key)

    return () => window.removeEventListener("keydown", key)
  }, [persist, finish])

  function update(value: Partial<Note>) {
    setDraft(old => ({ ...old, ...value }))
  }

  async function addImages(files: FileList | File[]) {
    for (const file of [...files]) {
      await addImage(file)
    }
  }

  async function addImage(file: File) {
    if (draftRef.current.images.length >= 10) {
      setError("Не более 10 изображений в заметке.")
      return
    }
    try {
      setImgBusy(true)
      const processed = await processImage(file, {
        quality: "balanced",
        maxOutputBytes: 2 * 1024 * 1024
      })
      await addProcessed([processed], [file.name])
    } catch {
      setError("Не удалось обработать изображение. Допустимы JPG, PNG, WebP.")
    } finally {
      setImgBusy(false)
    }
  }

  async function addProcessed(
    images: ProcessedImage[],
    names: string[] = []
  ) {
    const added: ImageData[] = []
    for (const [i, img] of images.entries()) {
      added.push({
        id: crypto.randomUUID(),
        type: img.mime,
        name: (names[i] || "image.webp").slice(0, 255),
        data: base64(new Uint8Array(await img.blob.arrayBuffer()))
      })
    }
    setDraft(old => ({
      ...old,
      images: [...old.images, ...added].slice(0, 10)
    }))
    setError("")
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

  return (
    <div className="overlay">
      <section
        className="editor"
        onPaste={e => {
          const files = [...e.clipboardData.files]
            .filter(f => f.type.startsWith("image/"))
          if (files.length) {
            e.preventDefault()
            void addImages(files)
          }
        }}
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault()
          const files = [...e.dataTransfer.files]
            .filter(f => f.type.startsWith("image/"))
          if (files.length) void addImages(files)
        }}
      >
        <div className="row">
          <button
            onClick={() => void finish()}
            aria-label="Закрыть"
          >
            <X size={20} />
          </button>

          <strong>Заметка</strong>

          <div className="spacer" />

          <button onClick={() => setPreview(!preview)}>
            {preview
              ? <Pencil size={18} />
              : <Eye size={18} />}
          </button>

          <button
            className="primary"
            onClick={() => void finish()}
          >
            <Check size={16} />
            Готово
          </button>
        </div>

        <input
          className="editor-title"
          placeholder="Без названия"
          maxLength={300}
          value={draft.title}
          onChange={e => update({ title: e.target.value })}
        />

        <div className="row wrap">
          <input
            className="flex"
            placeholder="Папка"
            maxLength={100}
            value={draft.folder}
            onChange={e => update({ folder: e.target.value })}
          />

          <TagInput
            value={parseTags(tags)}
            suggestions={allTags}
            onChange={next => setTags(next.join(", "))}
          />

          <select
            value={draft.color}
            onChange={e => update({
              color: e.target.value as Note["color"]
            })}
          >
            <option value="default">Обычная</option>
            <option value="violet">Фиолетовая</option>
            <option value="blue">Голубая</option>
            <option value="green">Зелёная</option>
            <option value="amber">Жёлтая</option>
            <option value="rose">Розовая</option>
          </select>
        </div>

        {preview ? (
          <article className="markdown">
            <ReactMarkdown
              remarkPlugins={[remarkGfm, remarkHighlight]}
              skipHtml
              components={{
                img: ({ alt }) => (
                  <span>
                    [Внешнее изображение отключено: {alt}]
                  </span>
                ),

                a: ({ href, children }) =>
                  href && /^https?:\/\//i.test(href)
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
              }}
            >
              {draft.body}
            </ReactMarkdown>
          </article>
        ) : (
          <>
          <FormattingToolbar
            editorRef={bodyRef}
            value={draft.body}
            onChange={body => update({ body })}
            onDraw={() => { setInkBase(undefined); setInk(true) }}
            onImage={() => setUploader(true)}
          />
          <textarea
            ref={bodyRef}
            className="editor-body"
            maxLength={1000000}
            placeholder={
              "# Новая заметка\n\n" +
              "Начните писать…\n\n" +
              "- [ ] Новая задача\n" +
              "- [x] Выполненная задача"
            }
            value={draft.body}
            spellCheck={false}
            onChange={e => update({ body: e.target.value })}
          />
          </>
        )}

        <div className="images">
          {draft.images.map(image => (
            <div key={image.id} className="image-wrap">
              <img
                src={
                  `data:${image.type};base64,${image.data}`
                }
                alt={image.name}
              />

              <button
                className="image-draw"
                title="Разметить"
                onClick={async () => {
                  const blob = await (await fetch(
                    `data:${image.type};base64,${image.data}`)).blob()
                  setInkBase(await createImageBitmap(blob))
                  setInk(true)
                }}
              >✎</button>
              <small className="image-size">
                {formatBytes(base64PayloadBytes(image.data))}
              </small>
              <button
                onClick={() => setDraft(old => ({
                  ...old,
                  images: old.images.filter(
                    i => i.id !== image.id
                  )
                }))}
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>

        {error && <p className="error">{error}</p>}

        <div className="row wrap">
          <button
            type="button"
            className="file-button"
            disabled={imgBusy || draft.images.length >= 10}
            onClick={() => setUploader(true)}
          >
            <ImagePlus size={17} />
            Изображение
          </button>

          <small>
            {draft.body.length} символов · картинку можно
            вставить Ctrl+V или перетащить сюда
          </small>
        </div>

        {ink && (
          <InkEditor
            baseImage={inkBase}
            onClose={() => setInk(false)}
            onSave={async (_doc, preview) => {
              const file = new File([preview], "drawing.png",
                { type: "image/png" })
              await addImage(file)
              setInk(false)
            }}
          />
        )}

        {uploader && (
          <ImageUploader
            availableSlots={10 - draft.images.length}
            onClose={() => setUploader(false)}
            onConfirm={async images => {
              await addProcessed(images)
              setUploader(false)
            }}
          />
        )}
        <div className="row wrap">

          <div className="spacer" />

          <small>{statusText} · Ctrl+S</small>
        </div>
      </section>
    </div>
  )
}
