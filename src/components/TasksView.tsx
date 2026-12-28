import { useMemo, useState } from "react"
import { LayoutList, Plus, ChevronDown, Kanban, Calendar } from "lucide-react"
import TasksBoard from "./TasksBoard"
import { formatNoteDateTime } from "../core/note-display"
import { type Note, noteTitle } from "../core/models"
import { groupTasks, TASKS_FOLDER, type Task, type TaskGroups, type TaskPatch } from "../core/tasks"
import { buildCapture } from "../core/quick-parse"

interface TasksViewProps {
  addQuick: (mode?: "note" | "task" | "checklist") => Promise<void>
  addTaskToNote: (noteId: string, raw: string) => void
  busy: boolean
  createList: (name: string) => string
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
  addQuick,
  addTaskToNote,
  busy,
  createList,
  doneTasks: allDone,
  editTask,
  inlineTaskDraft,
  notesById,
  openNote,
  openTasks: allOpen,
  quick,
  renderTask,
  rescheduleAllOverdue,
  run,
  setEditor,
  setInlineTaskDraft,
  setQuick,
  setShowDoneTasks,
  setShowImportChecklists,
  showImportChecklists,
  setTaskFilter,
  setTasksView,
  showDoneTasks,
  taskFilter,
  taskGroups: allGroups,
  tasks: allTasks,
  tasksView,
  todayStr,
  toggleTask
}: TasksViewProps) {
  const [listId, setListId] = useState("")
  const [newList, setNewList] = useState("")
  const lists = [...notesById.values()]
    .filter(n => n.folder === TASKS_FOLDER && !n.deleted && !n.archived)
    .sort((a, b) => a.created - b.created)
  const current = lists.find(n => n.id === listId)
  const tasks = useMemo(
    () => current ? allTasks.filter(t => t.noteId === current.id) : allTasks,
    [allTasks, current])
  const openTasks = current ? tasks.filter(t => !t.done) : allOpen
  const doneTasks = current ? tasks.filter(t => t.done) : allDone
  const taskGroups = useMemo(
    () => current ? groupTasks(tasks, todayStr) : allGroups,
    [current, tasks, todayStr, allGroups])

  // В выбранном списке задача дописывается в него, иначе — как раньше.
  function addTask() {
    if (!quick.trim()) return
    if (!current) { run(addQuick("task")); return }
    const capture = buildCapture("task", quick)
    if (!capture) return
    addTaskToNote(current.id, capture.body.replace(/^- \[ \] /, ""))
    setQuick("")
  }

  const priorityTasks = useMemo(
    () => openTasks.filter(t => t.priority > 0).sort((a, b) => b.priority - a.priority),
    [openTasks]
  )
  const upcomingTasks = useMemo(
    () => [...taskGroups.soon, ...taskGroups.later],
    [taskGroups.soon, taskGroups.later]
  )
  const tasksByNote = useMemo(() => {
    const byNote: { note: Note; items: Task[] }[] = []
    const idxByNote = new Map<string, number>()
    for (const t of taskGroups.none) {
      const note = notesById.get(t.noteId)
      if (!note) continue
      const existing = idxByNote.get(note.id)
      if (existing === undefined) {
        idxByNote.set(note.id, byNote.length)
        byNote.push({ note, items: [t] })
      } else {
        byNote[existing].items.push(t)
      }
    }
    return byNote
  }, [taskGroups.none, notesById])
  return (
    (
                <>
                  <div className="page-head">
                    <div className="page-head-title">
                      <h1>Задачи</h1>
                      <span className="page-count">{openTasks.length}</span>
                    </div>
                    <div className="view-toggle" role="group" aria-label="Вид задач">
                      <button
                        type="button"
                        className={tasksView === "list" ? "is-active" : ""}
                        onClick={() => setTasksView("list")}
                      >
                        <LayoutList size={15} /> Список
                      </button>
                      <button
                        type="button"
                        className={tasksView === "kanban" ? "is-active" : ""}
                        onClick={() => setTasksView("kanban")}
                      >
                        <Kanban size={15} /> Kanban
                      </button>
                      <button
                        type="button"
                        className={tasksView === "calendar" ? "is-active" : ""}
                        onClick={() => setTasksView("calendar")}
                      >
                        <Calendar size={15} /> Календарь
                      </button>
                    </div>
                  </div>

                  <div className="row wrap" role="group" aria-label="Списки задач" style={{ marginBottom: 10 }}>
                    <button type="button" className={current ? "" : "primary"}
                      onClick={() => setListId("")}>Все задачи</button>
                    {lists.map(l => (
                      <button key={l.id} type="button" className={current?.id === l.id ? "primary" : ""}
                        onClick={() => setListId(l.id)}>{noteTitle(l)}</button>
                    ))}
                    <input placeholder="Новый список…" aria-label="Название нового списка"
                      value={newList} disabled={busy}
                      onChange={e => setNewList(e.target.value)}
                      onKeyDown={e => {
                        if (e.key !== "Enter" || !newList.trim()) return
                        setListId(createList(newList))
                        setNewList("")
                      }} />
                    {current && <button type="button" onClick={() => openNote(current)}>Открыть как заметку</button>}
                  </div>

                  <div className="quick is-expanded">
                    <textarea
                      rows={2}
                      value={quick}
                      spellCheck={false}
                      placeholder="Новая задача… (Enter — добавить, Shift+Enter — перенос, например: Оплатить счёт завтра !! 🔁 monthly)"
                      onChange={e => setQuick(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault()
                          addTask()
                        }
                      }}
                    />
                    <div className="quick-chips">
                      {[
                        ["Сегодня", "сегодня"],
                        ["Завтра", "завтра"],
                        ["+7 дн.", "через 7 дней"],
                        ["Лёгкая", "#сложность/1"],
                        ["Средняя", "#сложность/2"],
                        ["Сложная", "#сложность/3"],
                        ["!", "!"],
                        ["!!", "!!"],
                        ["!!!", "!!!"],
                        ["🔁 день", "🔁 daily"],
                        ["🔁 нед.", "🔁 weekly"]
                      ].map(([label, token]) => (
                        <button
                          key={label}
                          type="button"
                          className="quick-chip"
                          onClick={() =>
                            setQuick(q =>
                              q.trim() ? q.trimEnd() + " " + token : token + " "
                            )
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="row wrap quick-actions-row">
                      <small className="muted">Enter — добавить</small>
                      <div className="spacer" />
                      {!current && <button
                        type="button"
                        disabled={!quick.trim()}
                        onClick={() => run(addQuick("checklist"))}
                      >
                        Чеклист
                      </button>}
                      <button
                        type="button"
                        className="primary"
                        disabled={!quick.trim()}
                        onClick={addTask}
                      >
                        <Plus size={15} /> Добавить задачу
                      </button>
                    </div>
                  </div>

                  <label
                    title="Выключено: такие чекбоксы — просто списки внутри заметок. Чтобы пункты стали задачами, перенесите заметку в обычную папку. В виджет Pogodel они не попадают." className="muted" style={{ display: "block", margin: "0 0 10px" }}>
                    <input
                      type="checkbox"
                      checked={showImportChecklists}
                      onChange={e => setShowImportChecklists(e.target.checked)}
                    />{" "}
                    Показывать чек-листы из «Импорта» и «Шаблонов»
                  </label>

                  {tasksView !== "list" ? (
                    <section className="panel">
                      <TasksBoard
                        mode={tasksView}
                        tasks={tasks}
                        groups={taskGroups}
                        doneTasks={doneTasks}
                        notesById={notesById}
                        todayStr={todayStr}
                        busy={busy}
                        onToggle={toggleTask}
                        onUpdate={editTask}
                        onOpenNote={openNote}
                        onPickDate={date =>
                          setQuick(q =>
                            q.trim() ? q.trimEnd() + " " + date : date + " ")}
                      />
                    </section>
                  ) : (
                    <section className="panel">
                      <div className="task-stats">
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "all" ? " active" : "")}
                          onClick={() => setTaskFilter("all")}
                        >
                          <strong>{openTasks.length}</strong>
                          <span>Открытые</span>
                        </button>
                        <button
                          type="button"
                          className={
                            "task-stat" +
                            (taskFilter === "overdue" ? " active" : "") +
                            (taskGroups.overdue.length ? " danger" : "")
                          }
                          onClick={() => setTaskFilter("overdue")}
                        >
                          <strong>{taskGroups.overdue.length}</strong>
                          <span>Просрочено</span>
                        </button>
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "today" ? " active" : "")}
                          onClick={() => setTaskFilter("today")}
                        >
                          <strong>{taskGroups.today.length}</strong>
                          <span>Сегодня</span>
                        </button>
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "upcoming" ? " active" : "")}
                          onClick={() => setTaskFilter("upcoming")}
                        >
                          <strong>{upcomingTasks.length}</strong>
                          <span>Ближайшие</span>
                        </button>
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "none" ? " active" : "")}
                          onClick={() => setTaskFilter("none")}
                        >
                          <strong>{taskGroups.none.length}</strong>
                          <span>Без срока</span>
                        </button>
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "priority" ? " active" : "")}
                          onClick={() => setTaskFilter("priority")}
                        >
                          <strong>{priorityTasks.length}</strong>
                          <span>Важные</span>
                        </button>
                        <button
                          type="button"
                          className={"task-stat" + (taskFilter === "done" ? " active" : "")}
                          onClick={() => setTaskFilter("done")}
                        >
                          <strong>{doneTasks.length}</strong>
                          <span>Выполнено</span>
                        </button>
                      </div>

                      {taskFilter === "all" && (
                        <>
                          {(
                            [
                              ["Просрочено", taskGroups.overdue],
                              ["Сегодня", taskGroups.today],
                              ["Ближайшие 7 дней", taskGroups.soon],
                              ["Позже", taskGroups.later]
                            ] as const
                          ).map(
                            ([label, list]) =>
                              list.length > 0 && (
                                <div key={label} className="task-group">
                                  <div className="task-group-head">
                                    <h4>{label} · {list.length}</h4>
                                    {label === "Просрочено" && !current && (
                                      <button
                                        type="button"
                                        className="outlined"
                                        style={{ fontSize: 12, padding: "4px 9px" }}
                                        onClick={rescheduleAllOverdue}
                                      >
                                        Перенести все на сегодня
                                      </button>
                                    )}
                                  </div>
                                  {list.map(renderTask)}
                                </div>
                              )
                          )}
                          {taskGroups.none.length > 0 && (
                            <div className="task-group">
                              <h4>Без срока · {taskGroups.none.length}</h4>
                              {tasksByNote.map(({ note, items }) => (
                                  <div key={note.id} className="task-note-group">
                                    <button
                                      type="button"
                                      className="task-note-group-head"
                                      onClick={() => openNote(note)}
                                    >
                                      <strong>{noteTitle(note)}</strong>
                                      <small className="muted">
                                        {formatNoteDateTime(note.created)} · {items.length}
                                      </small>
                                    </button>
                                    {items.map(renderTask)}
                                    <form
                                      className="task-inline-add"
                                      onSubmit={e => {
                                        e.preventDefault()
                                        addTaskToNote(note.id, inlineTaskDraft[note.id] ?? "")
                                      }}
                                    >
                                      <input
                                        placeholder="Добавить пункт в этот список…"
                                        value={inlineTaskDraft[note.id] ?? ""}
                                        onChange={e =>
                                          setInlineTaskDraft(prev => ({
                                            ...prev,
                                            [note.id]: e.target.value
                                          }))
                                        }
                                      />
                                      <button
                                        type="submit"
                                        aria-label="Добавить пункт" title="Добавить пункт"
                                        disabled={!(inlineTaskDraft[note.id] ?? "").trim()}
                                      >
                                        <Plus size={14} />
                                      </button>
                                    </form>
                                  </div>
                                ))}
                            </div>
                          )}
                          {!openTasks.length && (
                            <div className="empty-state"><p>Открытых задач нет. Добавьте задачу быстрым вводом выше — например, «отчёт завтра».</p></div>
                          )}
                          {doneTasks.length > 0 && (
                            <div className="task-done-section">
                              <button
                                type="button"
                                className="task-done-toggle"
                                onClick={() => setShowDoneTasks(!showDoneTasks)}
                              >
                                <ChevronDown
                                  size={14}
                                  style={{
                                    transform: showDoneTasks ? "" : "rotate(-90deg)"
                                  }}
                                />
                                Выполненные · {doneTasks.length}
                              </button>
                              {showDoneTasks && doneTasks.map(renderTask)}
                            </div>
                          )}
                        </>
                      )}

                      {taskFilter === "overdue" &&
                        (taskGroups.overdue.length ? (
                          taskGroups.overdue.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>Просроченных задач нет — всё по срокам.</p></div>
                        ))}
                      {taskFilter === "today" &&
                        (taskGroups.today.length ? (
                          taskGroups.today.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>На сегодня задач нет.</p></div>
                        ))}
                      {taskFilter === "upcoming" &&
                        (upcomingTasks.length ? (
                          upcomingTasks.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>Ближайших задач нет.</p></div>
                        ))}
                      {taskFilter === "none" &&
                        (taskGroups.none.length ? (
                          taskGroups.none.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>Задач без срока нет — у всех открытых есть дата.</p></div>
                        ))}
                      {taskFilter === "priority" &&
                        (priorityTasks.length ? (
                          priorityTasks.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>Задач с приоритетом пока нет. Приоритет ставится значком ⏫ в тексте задачи.</p></div>
                        ))}
                      {taskFilter === "done" &&
                        (doneTasks.length ? (
                          doneTasks.map(renderTask)
                        ) : (
                          <div className="empty-state"><p>Выполненных задач пока нет.</p></div>
                        ))}
                    </section>
                  )}
                </>
              )
  )
}
