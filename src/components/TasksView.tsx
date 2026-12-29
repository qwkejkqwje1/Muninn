import { useState } from "react"
import Chronicle from "./Chronicle"
import TasksBoard, { TaskInlineEditor } from "./TasksBoard"
import { type Note, noteTitle } from "../core/models"
import { DIFFICULTY_LABEL, TASKS_FOLDER, type Task, type TaskGroups, type TaskPatch } from "../core/tasks"
import { buildCapture } from "../core/quick-parse"

interface TasksViewProps {
  addQuick: (mode?: "note" | "task" | "checklist") => Promise<void>
  addTaskToNote: (noteId: string, raw: string) => void
  busy: boolean
  addSubtask: (noteId: string, taskId: string, raw: string) => void
  removeTask: (noteId: string, taskId: string) => void
  updateList: (id: string, patch: { title?: string; deleted?: boolean }) => void
  createList: (name: string, folder?: string, body?: string) => string
  doneTasks: Task[]
  editTask: (noteId: string, taskId: string, patch: TaskPatch) => void
  inlineTaskDraft: Record<string, string>
  notesById: Map<string, Note>
  openNote: (note: Note, recordHistory?: boolean) => void
  openTasks: Task[]
  quick: string
  renderTask: (task: Task) => React.ReactNode
  rescheduleAllOverdue: () => void
  run: (action: Promise<void>) => void
  setEditor: (note: Note | null) => void
  setInlineTaskDraft: React.Dispatch<React.SetStateAction<Record<string, string>>>
  setQuick: React.Dispatch<React.SetStateAction<string>>
  setShowDoneTasks: (value: boolean) => void
  setShowImportChecklists: (value: boolean) => void
  showImportChecklists: boolean
  setTaskFilter: (value: "all" | "today" | "overdue" | "upcoming" | "none" | "priority" | "done") => void
  setTasksView: (value: "list" | "kanban" | "calendar") => void
  showDoneTasks: boolean
  taskFilter: "all" | "today" | "overdue" | "upcoming" | "none" | "priority" | "done"
  taskGroups: TaskGroups
  tasks: Task[]
  tasksView: "list" | "kanban" | "calendar"
  todayStr: string
  toggleTask: (noteId: string, taskId: string) => void
}

export function TasksView({
  addSubtask, addTaskToNote, taskGroups, doneTasks, setQuick, busy, createList,
  updateList, removeTask, editTask, notesById, openNote, tasks, todayStr, toggleTask
}: TasksViewProps) {
  const [tab, setTab] = useState<"lists" | "kanban" | "history">("lists")
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [level, setLevel] = useState<Record<string, number>>({})
  const [due, setDue] = useState<Record<string, string>>({})
  const [editing, setEditing] = useState("")
  const [parent, setParent] = useState("")
  const [subDraft, setSubDraft] = useState("")
  const [only, setOnly] = useState("")
  const [naming, setNaming] = useState<{ id: string; text: string } | null>(null)

  const notes = [...notesById.values()]
  const lists = notes.filter(n => n.folder === TASKS_FOLDER && !n.deleted && !n.archived)
    .sort((a, b) => a.created - b.created)
  const listIds = new Set(lists.map(n => n.id))
  const loose = tasks.filter(t => !listIds.has(t.noteId))
  const open = (items: Task[]) => items.filter(t => !t.done).length
  const starred = tasks.filter(t => t.priority > 0 && !t.done)
  const shown = only === "" ? lists : lists.filter(l => l.id === only)

  function add(list: Note) {
    const capture = buildCapture("task", drafts[list.id] ?? "")
    if (!capture) return
    let line = capture.body.replace(/^- \[ \] /, "")
    if (level[list.id]) line += ` #сложность/${level[list.id]}`
    if (due[list.id] && !line.includes("📅")) line += ` 📅 ${due[list.id]}`
    addTaskToNote(list.id, line)
    setDrafts({ ...drafts, [list.id]: "" })
    setDue({ ...due, [list.id]: "" })
    setLevel({ ...level, [list.id]: 0 })
  }

  function saveName() {
    const text = naming?.text.trim()
    if (!naming || !text) return
    if (naming.id) updateList(naming.id, { title: text })
    else { createList(text); setOnly("") }
    setNaming(null)
  }

  // 1.0.30 (Т5): идентичность задачи — пара (noteId, taskId):
  // скопированная в другую заметку строка не путается с оригиналом.
  const keyOf = (t: Task) => t.noteId + ":" + t.id
  function row(t: Task) {
    if (editing === keyOf(t)) return (
      <TaskInlineEditor key={keyOf(t)} task={t} busy={busy} onCancel={() => setEditing("")}
        onSave={patch => { editTask(t.noteId, t.id, patch); setEditing("") }} />
    )
    return (
      <div key={keyOf(t)}>
      <div className={"gt-row d" + (t.difficulty ?? 0) + (t.sub ? " is-sub" : "") + (t.done ? " is-done" : "")}>
        <input type="checkbox" checked={t.done} disabled={busy} aria-label={t.title}
          onChange={() => toggleTask(t.noteId, t.id)} />
        <button type="button" className="gt-title" onClick={() => setEditing(keyOf(t))}>
          {t.title || "Без текста"}
          <small>
            {t.difficulty && <span className={"gt-level l" + t.difficulty}>{"●".repeat(t.difficulty)}{"○".repeat(3 - t.difficulty)} {DIFFICULTY_LABEL[t.difficulty]}</span>}
            {t.due && <span className={!t.done && t.due < todayStr ? "gt-late" : ""}>
              {t.due === todayStr ? "Сегодня" : t.due.split("-").reverse().join(".")}</span>}
            {t.repeat && <span>🔁</span>}
          </small>
        </button>
        {!t.sub && !t.done && <button type="button" className="gt-icon" title="Добавить подзадачу"
          aria-label="Добавить подзадачу"
          onClick={() => { setParent(parent === keyOf(t) ? "" : keyOf(t)); setSubDraft("") }}>↳</button>}
        <button type="button" className="gt-icon" aria-label="Удалить задачу" title="Удалить"
          onClick={() => { if (t.sub || window.confirm("Удалить задачу и её подзадачи?")) removeTask(t.noteId, t.id) }}>✕</button>
        {!t.done && <button type="button" className={"gt-icon" + (t.priority ? " is-star" : "")}
          aria-label="Отметить важной" aria-pressed={t.priority > 0}
          onClick={() => editTask(t.noteId, t.id, { priority: t.priority ? 0 : 2 })}>{t.priority ? "★" : "☆"}</button>}
      </div>
      {parent === keyOf(t) && <input className="gt-add is-sub" autoFocus placeholder="Подзадача и Enter"
        value={subDraft} onChange={e => setSubDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape") setParent("")
          if (e.key !== "Enter" || !subDraft.trim()) return
          addSubtask(t.noteId, t.id, subDraft)
          setSubDraft("")
        }} />}
      </div>
    )
  }

  function body(items: Task[]) {
    const done = items.filter(t => t.done)
    return <>
      {items.filter(t => !t.done).map(row)}
      {done.length > 0 && <details><summary>Выполнено: {done.length}</summary>{done.map(row)}</details>}
    </>
  }

  const tomorrow = new Date(todayStr + "T12:00")
  tomorrow.setDate(tomorrow.getDate() + 1)
  const days = [["Сегодня", todayStr], ["Завтра", tomorrow.toLocaleDateString("sv-SE")]]

  const nav = (id: string, label: string, count: number) => (
    <button type="button" key={id} className={only === id ? "is-active" : ""} onClick={() => setOnly(id)}>
      <span>{label}</span><small>{count || ""}</small>
    </button>
  )

  return <div className="gt-page">
    <div className="page-head">
      <div className="page-head-title"><h1>Задачи</h1></div>
      <div className="view-toggle" role="group" aria-label="Вид">
        {([["lists", "Списки"], ["kanban", "Канбан"], ["history", "Календарь"]] as const).map(([id, label]) => (
          <button type="button" key={id} className={tab === id ? "is-active" : ""} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
    </div>
    {naming && <div className="gt-dialog">
      <input autoFocus aria-label="Название списка" placeholder="Название списка" value={naming.text}
        onChange={e => setNaming({ ...naming, text: e.target.value })}
        onKeyDown={e => {
          if (e.key === "Enter") saveName()
          if (e.key === "Escape") setNaming(null)
        }} />
      <button type="button" className="gt-main" disabled={busy || !naming.text.trim()} onClick={saveName}>
        {naming.id ? "Переименовать" : "Создать"}</button>
      <button type="button" onClick={() => setNaming(null)}>Отмена</button>
    </div>}
    {tab === "history" ? (
      <Chronicle notes={notes} openNote={openNote} addNote={text => createList("", "Входящие", text)} />
    ) : tab === "kanban" ? (
      <TasksBoard mode="kanban" tasks={tasks} groups={taskGroups} doneTasks={doneTasks}
        notesById={notesById} todayStr={todayStr} busy={busy} onToggle={toggleTask}
        onUpdate={editTask} onOpenNote={openNote} onPickDate={date => setQuick(date)} />
    ) : (
      <div className="gt-layout">
        <nav className="gt-side" aria-label="Списки задач">
          <button type="button" className="gt-create" onClick={() => setNaming({ id: "", text: "" })}>＋ Создать список</button>
          {nav("", "Все задачи", open(tasks))}
          {nav("star", "★ Важные", starred.length)}
          {lists.map(l => nav(l.id, noteTitle(l), open(tasks.filter(t => t.noteId === l.id))))}
          {loose.length > 0 && nav("loose", "Из заметок", open(loose))}
        </nav>
        <div className="gt-board">
          {shown.map(list => (
            <section key={list.id} className="gt-card">
              <header>
                <h3>{noteTitle(list)}</h3>
                <details className="gt-menu" onClick={e => {
                  if ((e.target as HTMLElement).tagName === "BUTTON") e.currentTarget.open = false
                }}>
                  <summary aria-label="Действия со списком">⋮</summary>
                  <div>
                    <button type="button" onClick={() => setNaming({ id: list.id, text: list.title })}>Переименовать</button>
                    <button type="button" onClick={() => openNote(list)}>Открыть как заметку</button>
                    <button type="button" onClick={() => {
                      if (window.confirm("Переместить список в корзину?")) { updateList(list.id, { deleted: true }); setOnly("") }
                    }}>Удалить список</button>
                  </div>
                </details>
              </header>
              <div className="gt-new">
                <input className="gt-add" placeholder="⊕ Добавить задачу" value={drafts[list.id] ?? ""}
                  onChange={e => setDrafts({ ...drafts, [list.id]: e.target.value })}
                  onKeyDown={e => { if (e.key === "Enter") add(list) }} />
                <div className="gt-chips">
                  {days.map(([label, date]) => (
                    <button type="button" key={date} aria-pressed={due[list.id] === date}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => setDue({ ...due, [list.id]: due[list.id] === date ? "" : date })}>{label}</button>
                  ))}
                  {([1, 2, 3] as const).map(n => (
                    <button type="button" key={n} aria-pressed={level[list.id] === n} className={"gt-level l" + n}
                      title={DIFFICULTY_LABEL[n] + " задача"} onMouseDown={e => e.preventDefault()}
                      onClick={() => setLevel({ ...level, [list.id]: level[list.id] === n ? 0 : n })}>
                      {DIFFICULTY_LABEL[n]}
                    </button>
                  ))}
                </div>
              </div>
              {body(tasks.filter(t => t.noteId === list.id))}
              {!tasks.some(t => t.noteId === list.id) && <p className="gt-empty">Пока пусто</p>}
            </section>
          ))}
          {only === "" && loose.length > 0 && <section className="gt-card">
            <header><h3>Из заметок</h3></header>
            {body(loose)}
          </section>}
          {(only === "star" || only === "loose") && <section className="gt-card">
            <header><h3>{only === "star" ? "Важные" : "Из заметок"}</h3></header>
            {body(only === "star" ? starred : loose)}
          </section>}
          {!lists.length && !loose.length && only === "" && <p className="gt-empty">Нажмите «Создать список», чтобы начать.</p>}
        </div>
      </div>
    )}
  </div>
}
