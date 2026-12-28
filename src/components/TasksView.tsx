import { useState } from "react"
import Chronicle from "./Chronicle"
import { TaskInlineEditor } from "./TasksBoard"
import { type Note, noteTitle } from "../core/models"
import { DIFFICULTY_LABEL, TASKS_FOLDER, type Task, type TaskGroups, type TaskPatch } from "../core/tasks"
import { buildCapture } from "../core/quick-parse"

interface TasksViewProps {
  addQuick: (mode?: "note" | "task" | "checklist") => Promise<void>
  addTaskToNote: (noteId: string, raw: string) => void
  busy: boolean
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
  addTaskToNote, busy, createList, editTask, notesById, openNote,
  tasks, todayStr, toggleTask
}: TasksViewProps) {
  const [tab, setTab] = useState<"lists" | "history">("lists")
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [level, setLevel] = useState<Record<string, number>>({})
  const [editing, setEditing] = useState("")
  const [newList, setNewList] = useState("")

  const notes = [...notesById.values()]
  const lists = notes.filter(n => n.folder === TASKS_FOLDER && !n.deleted && !n.archived)
    .sort((a, b) => a.created - b.created)
  const listIds = new Set(lists.map(n => n.id))
  const loose = tasks.filter(t => !listIds.has(t.noteId))

  function add(list: Note) {
    const capture = buildCapture("task", drafts[list.id] ?? "")
    if (!capture) return
    const mark = level[list.id] ? ` #сложность/${level[list.id]}` : ""
    addTaskToNote(list.id, capture.body.replace(/^- \[ \] /, "") + mark)
    setDrafts({ ...drafts, [list.id]: "" })
  }

  function addList() {
    if (!newList.trim()) return
    createList(newList)
    setNewList("")
  }

  function row(t: Task) {
    if (editing === t.id) return (
      <TaskInlineEditor key={t.id} task={t} busy={busy} onCancel={() => setEditing("")}
        onSave={patch => { editTask(t.noteId, t.id, patch); setEditing("") }} />
    )
    return (
      <div key={t.id} className={"gt-row" + (t.done ? " is-done" : "")}>
        <input type="checkbox" checked={t.done} disabled={busy} aria-label={t.title}
          onChange={() => toggleTask(t.noteId, t.id)} />
        <button type="button" className="gt-title" onClick={() => setEditing(t.id)}>
          {t.title || "Без текста"}
          <small>
            {t.difficulty && <span className={"gt-level l" + t.difficulty}>{DIFFICULTY_LABEL[t.difficulty]}</span>}
            {t.due && <span className={!t.done && t.due < todayStr ? "gt-late" : ""}>
              {t.due === todayStr ? "Сегодня" : t.due.split("-").reverse().join(".")}</span>}
            {t.priority > 0 && <span>⭐</span>}
            {t.repeat && <span>🔁</span>}
          </small>
        </button>
      </div>
    )
  }

  function body(items: Task[]) {
    const done = items.filter(t => t.done)
    return <>
      {items.filter(t => !t.done).map(row)}
      {done.length > 0 && <details><summary>Выполненные ({done.length})</summary>{done.map(row)}</details>}
    </>
  }

  return <>
    <div className="page-head">
      <div className="page-head-title"><h1>Задачи</h1></div>
      <div className="view-toggle" role="group" aria-label="Вид">
        <button type="button" className={tab === "lists" ? "is-active" : ""} onClick={() => setTab("lists")}>Списки</button>
        <button type="button" className={tab === "history" ? "is-active" : ""} onClick={() => setTab("history")}>Хроника</button>
      </div>
    </div>
    {tab === "history" ? (
      <Chronicle notes={notes} openNote={openNote}
        addNote={text => createList("", "Входящие", text)} />
    ) : (
      <div className="gt-board">
        {lists.map(list => (
          <section key={list.id} className="gt-card">
            <header>
              <h3>{noteTitle(list)}</h3>
              <button type="button" title="Переименовать или удалить список" onClick={() => openNote(list)}>⋯</button>
            </header>
            <input className="gt-add" placeholder="+ Добавить задачу" value={drafts[list.id] ?? ""}
              onChange={e => setDrafts({ ...drafts, [list.id]: e.target.value })}
              onKeyDown={e => { if (e.key === "Enter") add(list) }} />
            {drafts[list.id] && <div className="gt-levels">
              {([1, 2, 3] as const).map(n => (
                <button type="button" key={n} aria-pressed={level[list.id] === n}
                  className={"gt-level l" + n}
                  onClick={() => setLevel({ ...level, [list.id]: level[list.id] === n ? 0 : n })}>
                  {DIFFICULTY_LABEL[n]}
                </button>
              ))}
              <button type="button" className="primary" onClick={() => add(list)}>Добавить</button>
            </div>}
            {body(tasks.filter(t => t.noteId === list.id))}
          </section>
        ))}
        <section className="gt-card">
          <header><h3>Новый список</h3></header>
          <input className="gt-add" placeholder="Название, например «Дом»" value={newList}
            onChange={e => setNewList(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") addList() }} />
          <button type="button" className="primary" disabled={busy || !newList.trim()} onClick={addList}>Создать список</button>
        </section>
        {loose.length > 0 && <section className="gt-card">
          <header><h3>Из заметок</h3></header>
          {body(loose)}
        </section>}
      </div>
    )}
  </>
}
