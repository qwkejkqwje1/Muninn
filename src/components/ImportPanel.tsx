import { useEffect, useRef, useState } from "react"
import {
  Check,
  CheckCircle2,
  CircleHelp,
  FolderOpen,
  ShieldCheck,
  Upload,
  X
} from "lucide-react"
import ImportWorker from "../import.worker?worker"
import {
  fileAttachment,
  type Files,
  type ImportReport,
  type Mode,
  type Source
} from "../core/import/types"
import { getImageQuality, processImage } from "../core/image-processing"
import { createThumbnailSafe } from "../core/thumbnails"
import { base64 } from "../core/crypto"
import type { FileAttachment, ImageData, Note } from "../core/models"

// Импорт 0.2.0: разбор архива — в воркере локально, запись —
// только после предпросмотра и подтверждения, одним persistV2
// через onImport владельца состояния (App.change).
const sources: Source[] = ["Keep", "Tasks", "Telegram", "Obsidian"]
const names = {
  Keep: "Google Keep",
  Tasks: "Google Tasks",
  Telegram: "Telegram",
  Obsidian: "Obsidian"
}
const formats = {
  Keep: "Google Takeout · ZIP",
  Tasks: "Google Takeout · JSON",
  Telegram: "Избранное · JSON",
  Obsidian: "Markdown · MD, ZIP"
}
const accepts = {
  Keep: ".zip,.json",
  Tasks: ".json,.zip",
  Telegram: ".json,.zip",
  Obsidian: ".md,.zip"
}
const help = {
  Keep: "В Google Takeout выберите только Google Keep и создайте архив ZIP. Загрузите его целиком, чтобы перенести изображения.",
  Tasks: "В Google Takeout выберите Google Tasks. Загрузите ZIP или извлеките из него файл Tasks.json.",
  Telegram:
    "В Telegram Desktop откройте «Избранное» → ⋮ → «Экспорт истории чата». Выберите JSON. Для переноса фото упакуйте result.json и папку photos в один ZIP.",
  Obsidian: "Упакуйте папку хранилища вместе с вложениями в ZIP или выберите несколько файлов .md."
}
const mimeByExt: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif"
}

interface Props {
  notes: Note[]
  disabled: boolean
  onImport: (added: Note[]) => Promise<void>
}

interface Result {
  count: number
  skipped: string[]
  warnings: string[]
  images: number
  files: number
}

function Details({
  title,
  items
}: {
  title: string
  items: string[]
}) {
  return (
    <details className="import-details">
      <summary>
        {title}: {items.length}
      </summary>
      <pre>{items.join("\n") || "Нет"}</pre>
    </details>
  )
}

export default function ImportPanel({
  notes,
  disabled,
  onImport
}: Props) {
  const [source, setSource] = useState<Source>("Keep")
  const [mode, setMode] = useState<Mode>("messages")
  const [folder, setFolder] = useState("Импорт/Keep")
  const [preview, setPreview] = useState<ImportReport>()
  const [done, setDone] = useState<Result>()
  const [include, setInclude] = useState(false)
  const [progress, setProgress] = useState("")
  const [error, setError] = useState("")
  const [drag, setDrag] = useState(false)
  const [saving, setSaving] = useState(false)

  const input = useRef<HTMLInputElement>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const worker = useRef<Worker | null>(null)
  const images = useRef<Files>(new Map())
  const selection = useRef<File[]>([])

  useEffect(() => () => worker.current?.terminate(), [])

  function reset(s: Source = source) {
    worker.current?.terminate()
    setSource(s)
    setFolder(s === "Obsidian" ? "" : "Импорт/" + s)
    setPreview(undefined)
    setDone(undefined)
    setInclude(false)
    setProgress("")
    setError("")
    images.current.clear()
    selection.current = []
  }

  function parse(files: File[], group = mode) {
    if (!files.length) return
    setError("")
    setPreview(undefined)

    if (
      files.some(f =>
        !accepts[source]
          .split(",")
          .some(ext => f.name.toLowerCase().endsWith(ext))
      )
    ) {
      setError("Неподдерживаемый файл. Выберите " + accepts[source])
      return
    }

    selection.current = files
    setProgress("Чтение и распаковка файлов…")
    worker.current?.terminate()

    let w: Worker
    try {
      w = worker.current = new ImportWorker()
    } catch {
      setProgress("")
      setError("Браузер не разрешил фоновый разбор.")
      return
    }

    w.onerror = () => {
      setError("Ошибка фонового разбора. Проверьте размер и формат файла.")
      setProgress("")
      w.terminate()
    }
    w.onmessage = ({ data }) => {
      if (data.progress) {
        setProgress(data.progress)
        return
      }
      setProgress("")
      w.terminate()
      if (data.error) {
        setError(data.error)
        return
      }
      images.current = data.images
      setPreview(data.result)
    }
    w.postMessage({
      source,
      mode: group,
      input: files,
      // Воркеру для дедупликации нужны только поля хэша и id:
      // тела существующих заметок не гоняем целиком лишний раз.
      notes: notes.map(({ title, body, id, created }) => ({
        title,
        body,
        id,
        created
      }))
    })
  }

  const all = preview?.candidates ?? []
  const selected = all.filter(c => include || !c.duplicate)
  const dups = all
    .filter(c => c.duplicate)
    .map(c => c.origin + ": дубликат")
  const warnings = all.flatMap(c =>
    c.warnings.map(w => `${c.origin}: ${w}`)
  )
  const total = selected.reduce((a, c) => a + c.paths.length, 0)
  const totalFiles = selected.reduce((a, c) => a + c.filePaths.length, 0)

  async function commit() {
    setError("")
    setSaving(true)

    try {
      const added: Note[] = []
      const ids = new Set(notes.map(n => n.id.toLowerCase()))
      const skipped = [
        ...preview!.skipped,
        ...(include ? [] : dups)
      ]
      const extraWarnings = [...warnings]
      let i = 0
      let count = 0
      let fileCount = 0

      for (const c of selected) {
        if (added.length + notes.length >= 20000) {
          skipped.push(c.origin + ": лимит 20 000 заметок")
          continue
        }

        const attachments: ImageData[] = []

        for (const p of c.paths) {
          setProgress(`Изображение ${++i} из ${total}`)

          try {
            const name = p.split("/").pop() ?? "image"
            const ext = name.split(".").pop()?.toLowerCase() ?? ""
            const file = new File(
              [images.current.get(p)!.slice() as BlobPart],
              name,
              { type: mimeByExt[ext] ?? "" }
            )
            const img = await processImage(file, {
              quality: getImageQuality(),
              maxOutputBytes: 2 * 1024 * 1024
            })
            const image: ImageData = {
              id: crypto.randomUUID(),
              type: img.mime,
              name: name.slice(0, 255),
              data: base64(
                new Uint8Array(await img.blob.arrayBuffer())
              ),
              size: img.storedBytes
            }
            const thumb = await createThumbnailSafe(image)
            if (thumb) {
              image.thumb = thumb
              image.thumbType = "image/webp"
            }
            attachments.push(image)
            count++
          } catch (e) {
            extraWarnings.push(
              `${c.origin}: не удалось обработать ${p}` +
              (e instanceof Error ? ` (${e.message})` : "")
            )
          }
        }

        const fileAttachments: FileAttachment[] = []
        for (const p of c.filePaths) {
          const bytes = images.current.get(p)
          if (!bytes) {
            extraWarnings.push(
              `${c.origin}: файл ${p} не найден в архиве`
            )
            continue
          }
          fileAttachments.push(fileAttachment(p, bytes))
          fileCount++
        }

        if (
          !attachments.length &&
          !fileAttachments.length &&
          (c.paths.length || c.filePaths.length) &&
          !c.note.title &&
          !c.note.body.trim()
        ) {
          skipped.push(c.origin + ": все вложения повреждены")
          continue
        }

        const id =
          c.sourceId && !ids.has(c.sourceId.toLowerCase())
            ? c.sourceId
            : crypto.randomUUID()
        ids.add(id.toLowerCase())

        added.push({
          ...c.note,
          id,
          folder: folder.trim() || c.note.folder,
          created: c.note.created ?? 0,
          updated: c.note.updated ?? c.note.created ?? 0,
          images: attachments,
          ...(fileAttachments.length
            ? { files: fileAttachments }
            : {})
        })
      }

      setProgress("Шифрование и сохранение…")
      // Одна запись persistV2 на весь импорт: при конфликте
      // ревизий локальное состояние не меняется вообще.
      if (added.length) await onImport(added)

      reset()
      setDone({
        count: added.length,
        skipped,
        warnings: extraWarnings,
        images: count,
        files: fileCount
      })
    } catch (e) {
      setError(
        "Изменения не сохранены. " +
        (e instanceof Error
          ? e.message
          : "Проверьте хранилище и попробуйте ещё раз.")
      )
    } finally {
      setProgress("")
      setSaving(false)
    }
  }

  const step = done ? 2 : preview || saving ? 1 : 0

  return (
    <div className="import-panel">
      <div className="row">
        <h3 className="flex">Импорт</h3>
        <button
          className="outlined"
          onClick={() => modal.current?.showModal()}
        >
          <CircleHelp size={17} />
          Как экспортировать?
        </button>
      </div>
      <p className="muted">
        Перенесите заметки, задачи и вложения из других сервисов.
        Файлы обрабатываются локально; запись — только после
        предпросмотра и подтверждения.
      </p>

      <div className="import-steps">
        {["Источник", "Предпросмотр", "Результат"].map((label, i) => (
          <div className={step >= i ? "reached" : ""} key={label}>
            <b>{i < step ? <Check size={16} /> : i + 1}</b>
            {label}
          </div>
        ))}
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {progress ? (
        <div className="import-center" aria-live="polite">
          <progress />
          <p>{progress}</p>
          {!saving && (
            <button className="outlined" onClick={() => reset()}>
              Отмена
            </button>
          )}
        </div>
      ) : done ? (
        <div>
          <h3>
            <CheckCircle2 size={18} /> Импорт завершён
          </h3>
          <p>
            Добавлено заметок: {done.count} · Изображений: {done.images}
            {done.files ? ` · Файлов: ${done.files}` : ""}
          </p>
          <Details title="Пропущено" items={done.skipped} />
          <Details title="Предупреждения" items={done.warnings} />
          <div className="actions">
            <button className="outlined" onClick={() => reset()}>
              Новый импорт
            </button>
          </div>
        </div>
      ) : preview ? (
        <div>
          <h3>{names[source]} · Предпросмотр</h3>
          <label className="setting">
            Папка назначения
            <input
              placeholder="Из пути и метаданных"
              maxLength={100}
              value={folder}
              onChange={e => setFolder(e.target.value)}
            />
          </label>
          {source === "Telegram" && (
            <label className="setting">
              Группировка
              <select
                value={mode}
                onChange={e => {
                  const m = e.target.value as Mode
                  setMode(m)
                  parse(selection.current, m)
                }}
              >
                <option value="messages">По сообщениям</option>
                <option value="days">По дням</option>
                <option value="smart">Умная · 10 минут</option>
                <option value="feed">Лента</option>
              </select>
            </label>
          )}
          <p>
            К добавлению: {selected.length} · Изображений: {total}
            {totalFiles ? ` · Файлов: ${totalFiles}` : ""}
          </p>
          <Details title="Дубликаты" items={dups} />
          <Details title="Пропущено при разборе" items={preview.skipped} />
          <Details title="Предупреждения" items={warnings} />
          {!!dups.length && (
            <label className="import-inline">
              <input
                type="checkbox"
                checked={include}
                onChange={e => setInclude(e.target.checked)}
              />
              Импортировать дубликаты всё равно
            </label>
          )}
          <ol className="import-list">
            {all.slice(0, 20).map(({ note: n, duplicate }, i) => (
              <li key={i}>
                {n.title || n.body.slice(0, 60) || "Без названия"}
                {duplicate ? " · дубликат" : ""}
              </li>
            ))}
          </ol>
          <div className="actions">
            <button className="outlined" onClick={() => reset()}>
              Отмена
            </button>
            <button
              className="primary"
              disabled={disabled || !selected.length}
              onClick={() => void commit()}
            >
              Импортировать
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="import-sources">
            {sources.map(s => (
              <button
                key={s}
                aria-pressed={s === source}
                className={s === source ? "selected" : ""}
                onClick={() => reset(s)}
              >
                <strong>{names[s]}</strong>
                <small>{formats[s]}</small>
                {s === source && <Check size={14} />}
              </button>
            ))}
          </div>
          <div
            className={"import-drop" + (drag ? " drag" : "")}
            onClick={() => input.current?.click()}
            onDragOver={e => {
              e.preventDefault()
              setDrag(true)
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={e => {
              e.preventDefault()
              setDrag(false)
              parse(Array.from(e.dataTransfer.files))
            }}
          >
            <p>
              {source === "Keep"
                ? "ZIP-архив Google Takeout или JSON-файл"
                : source === "Tasks"
                  ? "Файл Tasks.json или ZIP-архив Google Takeout"
                  : source === "Telegram"
                    ? "Файл result.json или ZIP-архив с фото"
                    : "ZIP-архив или несколько файлов .md"}
            </p>
            <button className="primary">
              <Upload size={18} />
              {source === "Obsidian" ? "Выбрать файлы" : "Выбрать файл"}
            </button>
          </div>
          <input
            hidden
            ref={input}
            type="file"
            accept={accepts[source]}
            multiple={source === "Obsidian"}
            onChange={e => {
              parse(Array.from(e.target.files ?? []))
              e.target.value = ""
            }}
          />
        </>
      )}

      <p className="muted import-privacy">
        <ShieldCheck size={18} />
        Файлы обрабатываются локально и не отправляются на сервер.
        Лимит импорта — 1 ГиБ; видео и аудио вне папки Attachments и
        прочие неподдерживаемые файлы внутри ZIP пропускаются и в
        лимит не входят, о пропущенных импорт сообщает в результате. Архив больше
        1 ГиБ разбей на части и импортируй по очереди — дубликаты
        пропустятся. На телефоне большие архивы лучше делить мельче.
      </p>

      <dialog ref={modal} className="import-dialog">
        <button
          className="import-close"
          aria-label="Закрыть"
          onClick={() => modal.current?.close()}
        >
          <X />
        </button>
        <h3>
          <FolderOpen size={18} /> Экспорт данных
        </h3>
        {sources.map(s => (
          <div key={s}>
            <h3>{names[s]}</h3>
            <p>{help[s]}</p>
          </div>
        ))}
      </dialog>
    </div>
  )
}
