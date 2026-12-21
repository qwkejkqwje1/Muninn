import { Check, Clock, Image as ImageIcon, ListChecks, Pin } from "lucide-react"
import { noteTitle, type Note } from "../core/models"
import {
  formatNoteDateTime,
  noteExcerpt,
  noteTaskProgress
} from "../core/note-display"

interface NoteRowProps {
  note: Note
  active: boolean
  selectMode: boolean
  selected: boolean
  onClick: (e: React.MouseEvent) => void
}

export default function NoteRow({
  note,
  active,
  selectMode,
  selected,
  onClick
}: NoteRowProps) {
  const excerpt = noteExcerpt(note.body, 110)
  const taskStats = noteTaskProgress(note)
  const created = formatNoteDateTime(note.created)

  return (
    <button
      type="button"
      draggable
      onDragStart={e => {
        e.dataTransfer.setData("application/x-muninn-note", note.id)
        e.dataTransfer.effectAllowed = "move"
      }}
      className={
        "note-row" +
        (active ? " is-active" : "") +
        (selectMode && selected ? " is-selected" : "")
      }
      aria-pressed={selectMode ? selected : active}
      onClick={onClick}
    >
      <div className="note-row-top">
        {selectMode && (
          <span className={"select-check" + (selected ? " on" : "")}>
            {selected && <Check size={12} />}
          </span>
        )}
        {note.color !== "default" && (
          <span className={"note-color-dot dot-" + note.color} />
        )}
        <span className="note-row-title">{noteTitle(note)}</span>
        {note.pinned && <Pin size={12} className="accent note-row-pin" />}
      </div>

      {excerpt && <div className="note-row-excerpt">{excerpt}</div>}

      <div className="note-row-meta">
        <span className="note-row-folder">{note.folder || "Входящие"}</span>
        <div className="note-row-right">
          {taskStats.total > 0 && (
            <span
              className={
                "note-row-badge" +
                (taskStats.done === taskStats.total ? " done" : "")
              }
            >
              <ListChecks size={11} />
              {taskStats.done}/{taskStats.total}
            </span>
          )}
          {note.images.length > 0 && (
            <span className="note-row-badge">
              <ImageIcon size={11} />
              {note.images.length}
            </span>
          )}
          <span className="note-row-date">
            <Clock size={11} />
            {created}
          </span>
        </div>
      </div>
    </button>
  )
}
