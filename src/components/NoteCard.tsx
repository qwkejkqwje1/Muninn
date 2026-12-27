import { Thumb } from "./Thumb"
import { LinkPreviews } from "./LinkPreviews"
import { isOnlyLink, noteLinks } from "../core/link-preview"
import { memo, useMemo } from "react"
import {
  Archive,
  Check,
  Clock,
  Palette,
  Paperclip,
  Pin,
  RotateCcw,
  Share2,
  Trash2
} from "lucide-react"
import { tasksFromNote, type Note } from "../core/models"
import {
  formatNoteDateTime,
  formatRelativeDate,
  noteExcerptSegments,
  noteTitleSegments,
  type PreviewSegment
} from "../core/note-display"
import { linkifyText } from "../core/linkify"

/**
 * Сегменты превью/заголовка: ссылки кликабельны, открываются в новой
 * вкладке и не открывают редактор заметки. Голый URL показываем
 * сокращённо, подпись markdown-ссылки — как написана.
 */
function renderSegments(segments: PreviewSegment[]) {
  return segments.map((segment, i) => {
    if (segment.type !== "link") {
      return <span key={i}>{segment.text}</span>
    }
    const bareLabel = segment.text.replace(/^https?:\/\/(www\.)?/i, "")
    const label = segment.bare
      ? bareLabel.slice(0, 42) +
        (bareLabel.length > 42 && segments[i + 1]?.text !== "…" ? "…" : "")
      : segment.text
    return (
      <a
        key={i}
        href={segment.href}
        target="_blank"
        rel="noopener noreferrer"
        className="card-inline-link"
        title={segment.href}
        onClick={e => e.stopPropagation()}
      >
        {label}
      </a>
    )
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
  onShare: (note: Note) => void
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
  onDeleteForever,
  onShare
}: NoteCardProps) {
  const { title, excerpt, tasks, visibleTasks, hiddenTaskCount, createdLabel, dateTooltip } =
    useMemo(() => {
      const t = noteTitleSegments(note)
      const allTasks = tasksFromNote(note)
      // На карточке до 3 пунктов (сначала открытые) и общий прогресс.
      const sortedTasks = [
        ...allTasks.filter(x => !x.done),
        ...allTasks.filter(x => x.done)
      ]
      const vis = sortedTasks.slice(0, 3)
      const hidden = Math.max(0, sortedTasks.length - vis.length)
      const exc = allTasks.length
        ? []
        : noteExcerptSegments(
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
        createdLabel: formatRelativeDate(note.created),
        dateTooltip: tip
      }
    }, [note, isList])

  const links = useMemo(() => noteLinks(note.body), [note.body])
  // Заметка из одной ссылки без названия — это сама строка превью.
  const linkOnly = !note.title.trim() && !note.images.length &&
    !tasks.length && isOnlyLink(note.body)
  // Несколько картинок показываются плиткой, не больше трёх.
  const shown = note.images.slice(0, 3)
  const extra = note.images.length - shown.length
  const bare = note.images.length > 0 && !note.title.trim() &&
    !note.body.replace(/!?\[[^\]]*\]\(muninn-img:[^)]+\)/gi, "").trim()
  const fileCount = note.files?.length ?? 0

  return (
    <article
      draggable
      onDragStart={e => {
        e.dataTransfer.setData("application/x-muninn-note", note.id)
        e.dataTransfer.setData("application/x-muninn-notes", JSON.stringify([note.id]))
        e.dataTransfer.effectAllowed = "move"
      }}
      className={
        "card color-" +
        note.color +
        (note.pattern ? " pattern-" + note.pattern : "") +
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
        data-card
        data-note-id={note.id}
        aria-pressed={selectMode ? selected : undefined}
        onKeyDown={e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            onOpen(note, e.shiftKey)
          }
        }}
        onClick={e => onOpen(note, e.shiftKey)}
      >
        {shown.length > 0 && (
          <div className={"card-cover-wrap covers-" + shown.length}>
            {shown.map(image => (
              <Thumb key={image.id} image={image} className="cover" />
            ))}
            {extra > 0 && (
              <span className="card-cover-count">+{extra}</span>
            )}
          </div>
        )}

        {!linkOnly && !bare && (
          <div className="card-head">
            <strong className="card-title">{renderSegments(title)}</strong>
            {note.pinned && <Pin size={13} className="pin-mark" />}
          </div>
        )}

        {visibleTasks.length > 0 ? (
          <div
            className="card-checklist"
            onClick={e => e.stopPropagation()}
          >
            <div className="card-progress">
              <progress
                max={tasks.length}
                value={tasks.filter(t => t.done).length}
                aria-label="Выполнено пунктов"
              />
              <span>
                {tasks.filter(t => t.done).length} из {tasks.length}
              </span>
            </div>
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
                <span>
                  {task.title
                    ? renderSegments(linkifyText(task.title))
                    : "Без текста"}
                </span>
              </label>
            ))}
            {hiddenTaskCount > 0 && (
              <span className="card-check-more">
                + ещё {hiddenTaskCount}
              </span>
            )}
          </div>
        ) : (
          !linkOnly && excerpt.length > 0 && (
            <p className="excerpt">{renderSegments(excerpt)}</p>
          )
        )}

        <LinkPreviews links={links} />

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
                title={"Открыть тег " + t}
                onClick={e => {
                  e.stopPropagation()
                  onSelectTag(t)
                }}
              >
                {t}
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
          <span className="card-folder" title={note.folder || "Входящие"}>
            {note.folder === "Входящие" ? "" : note.folder.split("/").pop()}
          </span>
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
              title="Поделиться заметкой по ссылке"
              aria-label="Поделиться заметкой"
              onClick={e => {
                e.stopPropagation()
                onShare(note)
              }}
            >
              <Share2 size={15} />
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
