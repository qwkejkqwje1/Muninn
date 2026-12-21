import { memo, useMemo } from "react"
import {
  Archive,
  Check,
  Clock,
  Palette,
  Paperclip,
  Pin,
  RotateCcw,
  Trash2
} from "lucide-react"
import { noteTitle, tasksFromNote, type Note } from "../core/models"
import {
  formatNoteDateTime,
  noteExcerpt
} from "../core/note-display"

const URL_SPLIT = /(https?:\/\/[^\s<>"')]+)/gi

function renderTextWithLinks(text: string) {
  const parts = text.split(URL_SPLIT)
  if (parts.length === 1) return text
  return parts.map((part, i) => {
    if (/^https?:\/\//i.test(part)) {
      const label = part.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 42)
      return (
        <a
          key={i}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="card-inline-link"
          title={part}
          onClick={e => e.stopPropagation()}
        >
          {label}
          {part.length > 48 ? "…" : ""}
        </a>
      )
    }
    return <span key={i}>{part}</span>
  })
}

const COLORS: readonly [Note["color"], string][] = [
  ["default", "Без цвета"],
  ["amber", "Янтарный"],
  ["green", "Зелёный"],
  ["blue", "Синий"],
  ["violet", "Фиолетовый"],
  ["rose", "Розовый"]
]

export interface NoteCardProps {
  note: Note
  isList: boolean
  isTrash: boolean
  selectMode: boolean
  selected: boolean
  colorMenuOpen: boolean
  onOpen: (note: Note, shiftKey: boolean) => void
  onToggleTask: (noteId: string, taskId: string) => void
  onSelectTag: (tag: string) => void
  onToggleColorMenu: (noteId: string | null) => void
  onSetColor: (note: Note, color: Note["color"]) => void
  onTogglePin: (note: Note) => void
  onToggleArchive: (note: Note) => void
  onTrash: (note: Note) => void
  onRestore: (note: Note) => void
  onDeleteForever: (noteId: string) => void
}

const NoteCard = memo(function NoteCard({
  note,
  isList,
  isTrash,
  selectMode,
  selected,
  colorMenuOpen,
  onOpen,
  onToggleTask,
  onSelectTag,
  onToggleColorMenu,
  onSetColor,
  onTogglePin,
  onToggleArchive,
  onTrash,
  onRestore,
  onDeleteForever
}: NoteCardProps) {
  const { title, excerpt, tasks, visibleTasks, hiddenTaskCount, createdLabel, dateTooltip } =
    useMemo(() => {
      const t = noteTitle(note)
      const allTasks = tasksFromNote(note)
      // Показываем до 6 пунктов чеклиста прямо на карточке (сначала открытые)
      const sortedTasks = [
        ...allTasks.filter(x => !x.done),
        ...allTasks.filter(x => x.done)
      ]
      const vis = sortedTasks.slice(0, 6)
      const hidden = Math.max(0, sortedTasks.length - vis.length)
      const exc = allTasks.length
        ? ""
        : noteExcerpt(
            note.body,
            isList ? 180 : 210,
            !note.title.trim()
          )
      const created = formatNoteDateTime(note.created)
      const updated = formatNoteDateTime(note.updated)
      const tip =
        note.updated && note.updated !== note.created
          ? `Создано: ${created} · Изменено: ${updated}`
          : `Создано: ${created}`
      return {
        title: t,
        excerpt: exc,
        tasks: allTasks,
        visibleTasks: vis,
        hiddenTaskCount: hidden,
        createdLabel: created,
        dateTooltip: tip
      }
    }, [note, isList])

  const cover = note.images[0]
  const coverSrc = cover?.thumb
    ? `data:${cover.thumbType ?? "image/webp"};base64,${cover.thumb}`
    : cover?.data
      ? `data:${cover.type};base64,${cover.data}`
      : null
  const fileCount = note.files?.length ?? 0

  return (
    <article
      draggable
      onDragStart={e => {
        e.dataTransfer.setData("application/x-muninn-note", note.id)
        e.dataTransfer.effectAllowed = "move"
      }}
      className={
        "card color-" +
        note.color +
        (isList ? " card-list" : "") +
        (selectMode && selected ? " card-selected" : "")
      }
    >
      {selectMode && (
        <span
          className={"card-check" + (selected ? " checked" : "")}
          aria-hidden="true"
        >
          {selected && <Check size={14} />}
        </span>
      )}

      <div
        role="button"
        tabIndex={0}
        className="card-main"
        aria-pressed={selectMode ? selected : undefined}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            onOpen(note, e.shiftKey)
          }
        }}
        onClick={e => onOpen(note, e.shiftKey)}
      >
        {coverSrc && (
          <div className="card-cover-wrap">
            <img className="cover" src={coverSrc} alt="" loading="lazy" />
            {note.images.length > 1 && (
              <span className="card-cover-count">+{note.images.length - 1}</span>
            )}
          </div>
        )}

        <div className="card-head">
          <strong className="card-title">{title}</strong>
          {note.pinned && <Pin size={13} className="pin-mark" />}
        </div>

        {visibleTasks.length > 0 ? (
          <div
            className="card-checklist"
            onClick={e => e.stopPropagation()}
          >
            {visibleTasks.map(task => (
              <label
                key={task.id}
                className={"card-check-item" + (task.done ? " is-done" : "")}
              >
                <input
                  type="checkbox"
                  checked={task.done}
                  onChange={() => onToggleTask(note.id, task.id)}
                />
                <span>{task.title || "Без текста"}</span>
              </label>
            ))}
            {hiddenTaskCount > 0 && (
              <span className="card-check-more">
                + ещё {hiddenTaskCount}
              </span>
            )}
          </div>
        ) : (
          excerpt && <p className="excerpt">{renderTextWithLinks(excerpt)}</p>
        )}

        {(note.tags.length > 0 || fileCount > 0 || tasks.length > 0) && (
          <div className="card-tags">
            {fileCount > 0 && (
              <span className="card-task-badge" title={`Файлов: ${fileCount}`}>
                <Paperclip size={11} /> {fileCount}
              </span>
            )}
            {note.tags.slice(0, isList ? 4 : 6).map(t => (
              <span
                key={t}
                className="tag-pill is-clickable"
                title={"Открыть раздел #" + t}
                onClick={e => {
                  e.stopPropagation()
                  onSelectTag(t)
                }}
              >
                #{t}
              </span>
            ))}
            {note.tags.length > (isList ? 4 : 6) && (
              <span className="tag-pill muted">
                +{note.tags.length - (isList ? 4 : 6)}
              </span>
            )}
          </div>
        )}

        <div className="card-meta" title={dateTooltip}>
          <span className="card-folder">{note.folder || "Входящие"}</span>
          <span className="card-date">
            <Clock size={12} />
            {createdLabel}
          </span>
        </div>
      </div>

      <div className="actions">
        {isTrash ? (
          <>
            <button
              type="button"
              title="Восстановить"
              onClick={() => onRestore(note)}
            >
              <RotateCcw size={15} />
            </button>
            <button
              type="button"
              title="Удалить навсегда"
              onClick={() => onDeleteForever(note.id)}
            >
              <Trash2 size={15} />
            </button>
          </>
        ) : (
          <>
            <div className="card-color-wrap">
              <button
                type="button"
                title="Цвет карточки"
                aria-label="Цвет карточки"
                onClick={e => {
                  e.stopPropagation()
                  onToggleColorMenu(colorMenuOpen ? null : note.id)
                }}
              >
                <Palette size={15} />
              </button>
              {colorMenuOpen && (
                <div
                  className="card-color-popover"
                  onClick={e => e.stopPropagation()}
                >
                  {COLORS.map(([c, label]) => (
                    <button
                      key={c}
                      type="button"
                      title={label}
                      aria-label={label}
                      className={
                        "color-dot-btn dot-" +
                        c +
                        (note.color === c ? " active" : "")
                      }
                      onClick={() => {
                        onSetColor(note, c)
                        onToggleColorMenu(null)
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              title={note.pinned ? "Открепить" : "Закрепить"}
              onClick={() => onTogglePin(note)}
            >
              <Pin size={15} />
            </button>
            <button
              type="button"
              title={note.archived ? "Из архива" : "В архив"}
              onClick={() => onToggleArchive(note)}
            >
              <Archive size={15} />
            </button>
            <button
              type="button"
              title="В корзину"
              onClick={() => onTrash(note)}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
      </div>
    </article>
  )
})

export default NoteCard
