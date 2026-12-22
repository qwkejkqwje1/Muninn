import { LayoutList, Plus, ChevronDown, Kanban, Calendar } from "lucide-react"
import TasksBoard from "./TasksBoard"
import { formatNoteDateTime } from "../core/note-display"
import { type Note, noteTitle } from "../core/models"

// Вынесено из App.tsx без изменения поведения. Типы props уточнить.
export function TasksView({
  addQuick,
  addTaskToNote,
  busy,
  doneTasks,
  editTask,
  inlineTaskDraft,
  notesById,
  openNote,
  openTasks,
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
  taskGroups,
  tasks,
  tasksView,
  todayStr,
  toggleTask
}: any) {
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

                  <div className="quick is-expanded">
                    <textarea
                      rows={2}
                      value={quick}
                      spellCheck={false}
                      placeholder="Новая задача… (Enter — добавить, Shift+Enter — перенос, например: Оплатить счёт завтра !! 🔁 monthly)"
                      onChange={(e: any) => setQuick(e.target.value)}
                      onKeyDown={(e: any) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault()
                          if (quick.trim()) run(addQuick("task"))
                        }
                      }}
                    />
                    <div className="quick-chips">
                      {[
                        ["Сегодня", "сегодня"],
                        ["Завтра", "завтра"],
                        ["+7 дн.", "через 7 дней"],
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
                            setQuick((q: any) =>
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
                      <button
                        type="button"
                        disabled={!quick.trim()}
                        onClick={() => run(addQuick("checklist"))}
                      >
                        Чеклист
                      </button>
                      <button
                        type="button"
                        className="primary"
                        disabled={!quick.trim()}
                        onClick={() => run(addQuick("task"))}
                      >
                        <Plus size={15} /> Добавить задачу
                      </button>
                    </div>
                  </div>

                  <label className="muted" style={{ display: "block", margin: "0 0 10px" }}>
                    <input
                      type="checkbox"
                      checked={showImportChecklists}
                      onChange={e => setShowImportChecklists(e.target.checked)}
                    />{" "}
                    Показывать чек-листы из импорта в задачах
                    <span style={{ display: "block", fontSize: 12.5 }}>
                      По умолчанию чекбоксы заметок из «Импорт» и «Шаблоны» —
                      просто списки внутри заметок и в задачи не попадают.
                      Перенос заметки в обычную папку возвращает её пункты
                      сюда. В виджет Pogodel чек-листы импорта не попадают
                      никогда, независимо от этого тумблера.
                    </span>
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
                        onOpenNote={setEditor}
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
                          className={"task-stat" + (taskFilter === "priority" ? " active" : "")}
                          onClick={() => setTaskFilter("priority")}
                        >
                          <strong>{openTasks.filter((t: any) => t.priority > 0).length}</strong>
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
                                    {label === "Просрочено" && (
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
                              {(() => {
                                // Группируем чеклисты (в т.ч. из Google Keep) по заметке-источнику,
                                // сохраняя хронологию заметок и точный порядок пунктов внутри.
                                const byNote: { note: Note; items: typeof taskGroups.none }[] = []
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
                                return byNote.map(({ note, items }) => (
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
                                      onSubmit={(e: any) => {
                                        e.preventDefault()
                                        addTaskToNote(note.id, inlineTaskDraft[note.id] ?? "")
                                      }}
                                    >
                                      <input
                                        placeholder="Добавить пункт в этот список…"
                                        value={inlineTaskDraft[note.id] ?? ""}
                                        onChange={(e: any) =>
                                          setInlineTaskDraft((prev: any) => ({
                                            ...prev,
                                            [note.id]: e.target.value
                                          }))
                                        }
                                      />
                                      <button
                                        type="submit"
                                        title="Добавить пункт"
                                        disabled={!(inlineTaskDraft[note.id] ?? "").trim()}
                                      >
                                        <Plus size={14} />
                                      </button>
                                    </form>
                                  </div>
                                ))
                              })()}
                            </div>
                          )}
                          {!openTasks.length && (
                            <p className="muted">Открытых задач нет.</p>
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
                          <p className="muted">Просроченных задач нет.</p>
                        ))}
                      {taskFilter === "today" &&
                        (taskGroups.today.length ? (
                          taskGroups.today.map(renderTask)
                        ) : (
                          <p className="muted">На сегодня задач нет.</p>
                        ))}
                      {taskFilter === "priority" &&
                        (openTasks.filter((t: any) => t.priority > 0).length ? (
                          openTasks
                            .filter((t: any) => t.priority > 0)
                            .sort((a: any, b: any) => b.priority - a.priority)
                            .map(renderTask)
                        ) : (
                          <p className="muted">Задач с приоритетом пока нет.</p>
                        ))}
                      {taskFilter === "done" &&
                        (doneTasks.length ? (
                          doneTasks.map(renderTask)
                        ) : (
                          <p className="muted">Выполненных задач пока нет.</p>
                        ))}
                    </section>
                  )}
                </>
              )
  )
}
