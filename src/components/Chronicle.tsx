import { useState } from "react"
import { noteTitle, tasksFromNote, type Note } from "../core/models"
import { TASKS_FOLDER } from "../core/tasks"
import { formatDate } from "../core/quick-parse"

type Event = { key: string; kind: "note" | "done" | "added"; text: string; note: Note }
const ICON = { note: "📝", done: "✅", added: "➕" }
const HINT = { note: "заметка", done: "выполнено", added: "добавлено" }

// Хроника: что было в каждый день — заметки и задачи.
export default function Chronicle({ notes, openNote, addNote }: {
  notes: Note[]
  openNote: (note: Note) => void
  addNote?: (text: string) => void
}) {
  const [day, setDay] = useState("")
  const [limit, setLimit] = useState(14)
  const [draft, setDraft] = useState("")

  const days = new Map<string, Event[]>()
  const put = (date: string, e: Event) => days.set(date, [...(days.get(date) ?? []), e])
  for (const note of notes) {
    if (note.deleted) continue
    if (note.folder !== TASKS_FOLDER) put(formatDate(new Date(note.created)),
      { key: note.id, kind: "note", text: noteTitle(note), note })
    for (const t of tasksFromNote(note)) {
      if (t.added) put(t.added, { key: t.id + "a", kind: "added", text: t.title, note })
      if (t.done && t.completed) put(t.completed, { key: t.id + "d", kind: "done", text: t.title, note })
    }
  }
  const all = [...days.keys()].sort().reverse()
  const shown = day ? [day] : all.slice(0, limit)

  return (
    <div className="chron">
      {addNote && <input className="gt-add" placeholder="Новая заметка — напишите и нажмите Enter"
        value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key !== "Enter" || !draft.trim()) return
          addNote(draft.trim())
          setDraft("")
          setDay("")
        }} />}
      <label className="muted">Показать день: <input type="date" value={day}
        onChange={e => setDay(e.target.value)} /></label>
      {shown.map(date => (
        <section key={date}>
          <h4>{new Date(date + "T00:00").toLocaleDateString("ru-RU",
            { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h4>
          {(days.get(date) ?? []).map(e => (
            <button type="button" key={e.key} className="chron-item" onClick={() => openNote(e.note)}>
              <span title={HINT[e.kind]}>{ICON[e.kind]}</span> {e.text || "Без текста"}
            </button>
          ))}
          {!days.has(date) && <p className="muted">В этот день записей нет.</p>}
        </section>
      ))}
      {!day && all.length > limit &&
        <button type="button" onClick={() => setLimit(limit + 30)}>Показать раньше</button>}
    </div>
  )
}
