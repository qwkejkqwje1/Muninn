import { useMemo, useState } from "react"
import { noteTitle, type Note } from "../core/models"
import { formatNoteDateTime } from "../core/note-display"
import {
  parseProperties, propertyColumns, propertyText
} from "../core/properties"

// Bases-подобная таблица (0.8): строки — заметки текущей выборки,
// колонки — самые частые свойства frontmatter. Рендер порциями,
// чтобы 1793 заметки не вешали список; сортировка по клику на колонку.
const PAGE = 200

export default function BasesTable({
  notes, open
}: {
  notes: Note[]
  open: (note: Note) => void
}) {
  const [sortKey, setSortKey] = useState<string>("")
  const [asc, setAsc] = useState(true)
  const [shown, setShown] = useState(PAGE)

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
  return (
    <section className="panel bases-panel">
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
    </section>
  )
}
