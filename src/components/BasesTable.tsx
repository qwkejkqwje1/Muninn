import { useMemo, useState } from "react"
import { noteTitle, type Note } from "../core/models"
import { formatNoteDateTime } from "../core/note-display"
import {
  parseProperties, propertyColumns, propertyText, setProperty
} from "../core/properties"

// Bases-подобная таблица (0.8): строки — заметки текущей выборки,
// колонки — самые частые свойства frontmatter. Рендер порциями,
// чтобы 1793 заметки не вешали список; сортировка по клику на колонку.
const PAGE = 200

export default function BasesTable({
  notes, open, saveNote
}: {
  notes: Note[]
  open: (note: Note) => void
  saveNote?: (note: Note) => void
}) {
  const [sortKey, setSortKey] = useState<string>("")
  const [asc, setAsc] = useState(true)
  const [shown, setShown] = useState(PAGE)
  const [mode, setMode] = useState<"table" | "kanban">("table")
  const [kanbanKey, setKanbanKey] = useState<string>("")
  const [dragOver, setDragOver] = useState<string | null>(null)

  const columns = useMemo(
    () => propertyColumns(notes.map(n => n.body)), [notes])
  const rows = useMemo(() => {
    const parsed = notes.map(note => ({
      note, values: parseProperties(note.body).values
    }))
    if (!sortKey) return parsed
    const value = (row: typeof parsed[number]) =>
      sortKey === "__title" ? noteTitle(row.note)
        : sortKey === "__folder" ? row.note.folder
        : sortKey === "__updated" ? String(row.note.updated).padStart(16, "0")
        : propertyText(row.values[sortKey])
    return [...parsed].sort((a, b) => {
      const cmp = value(a).localeCompare(value(b), "ru", { numeric: true })
      return asc ? cmp : -cmp
    })
  }, [notes, sortKey, asc])

  const head = (key: string, label: string) => (
    <th key={key}>
      <button
        type="button"
        className="bases-sort"
        onClick={() => {
          if (sortKey === key) setAsc(v => !v)
          else { setSortKey(key); setAsc(true) }
        }}
      >
        {label}{sortKey === key ? (asc ? " ↑" : " ↓") : ""}
      </button>
    </th>
  )

  if (!notes.length) return <p className="muted">Здесь пока пусто.</p>

  const activeKey = columns.includes(kanbanKey) ? kanbanKey : columns[0]
  const kanbanGroups = new Map<string, Note[]>()
  if (mode === "kanban" && activeKey) {
    for (const { note, values } of rows) {
      const value = propertyText(values[activeKey])
      const list = kanbanGroups.get(value) ?? []
      list.push(note)
      kanbanGroups.set(value, list)
    }
  }
  const kanbanValues = [...kanbanGroups.keys()].sort((a, b) =>
    a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "ru", { numeric: true }))

  return (
    <section className="panel bases-panel">
      {columns.length > 0 && (
        <div className="bases-toolbar">
          <div className="view-toggle" role="group" aria-label="Вид таблицы">
            <button
              type="button"
              className={mode === "table" ? "is-active" : ""}
              onClick={() => setMode("table")}
            >
              Таблица
            </button>
            <button
              type="button"
              className={mode === "kanban" ? "is-active" : ""}
              onClick={() => setMode("kanban")}
            >
              Канбан
            </button>
          </div>
          {mode === "kanban" && (
            <select
              aria-label="Свойство канбана"
              value={activeKey}
              onChange={e => setKanbanKey(e.target.value)}
            >
              {columns.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          )}
        </div>
      )}
      {mode === "kanban" && activeKey ? (
        <div className="kanban-board bases-kanban">
          {kanbanValues.map(value => (
            <div
              key={value || "__empty"}
              className={"kanban-col" + (dragOver === value ? " is-dragover" : "")}
              onDragOver={e => {
                if (!saveNote) return
                e.preventDefault()
                setDragOver(value)
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={e => {
                e.preventDefault()
                setDragOver(null)
                const noteId = e.dataTransfer.getData("text/muninn-note")
                const note = notes.find(n => n.id === noteId)
                if (!note || !saveNote) return
                if (propertyText(parseProperties(note.body).values[activeKey]) === value) return
                saveNote({
                  ...note,
                  body: setProperty(note.body, activeKey, value || null),
                  updated: Date.now()
                })
              }}
            >
              <div className="kanban-col-head">
                <strong>{value || "Без значения"}</strong>
                <span className="badge">{kanbanGroups.get(value)!.length}</span>
              </div>
              <div className="kanban-col-body">
                {kanbanGroups.get(value)!.slice(0, 100).map(note => (
                  <div
                    key={note.id}
                    className="kanban-card"
                    draggable={Boolean(saveNote)}
                    onDragStart={e => {
                      e.dataTransfer.setData("text/muninn-note", note.id)
                      e.dataTransfer.effectAllowed = "move"
                    }}
                    onDragEnd={() => setDragOver(null)}
                  >
                    <button
                      type="button"
                      className="kanban-card-title"
                      onClick={() => open(note)}
                    >
                      {noteTitle(note)}
                    </button>
                    <small className="muted">{note.folder || "Входящие"}</small>
                  </div>
                ))}
                {kanbanGroups.get(value)!.length > 100 && (
                  <small className="muted">
                    …и ещё {kanbanGroups.get(value)!.length - 100}
                  </small>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <>
      
      {!columns.length && (
        <p className="muted">
          Свойств у заметок выборки пока нет. Добавьте в редакторе
          блок «Свойства» — колонки появятся здесь сами.
        </p>
      )}
      <div className="bases-scroll">
        <table className="bases-table">
          <thead>
            <tr>
              {head("__title", "Заметка")}
              {head("__folder", "Папка")}
              {columns.map(c => head(c, c))}
              {head("__updated", "Изменена")}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map(({ note, values }) => (
              <tr key={note.id} onClick={() => open(note)}>
                <td className="bases-title">{noteTitle(note)}</td>
                <td>{note.folder || "Входящие"}</td>
                {columns.map(c => (
                  <td key={c}>{propertyText(values[c])}</td>
                ))}
                <td>{formatNoteDateTime(note.updated)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > shown && (
        <button
          type="button"
          className="bases-more"
          onClick={() => setShown(v => v + PAGE)}
        >
          Показать ещё ({rows.length - shown})
        </button>
      )}
        </>
      )}
    </section>
  )
}
