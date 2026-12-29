import { useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, Repeat } from "lucide-react"
import { noteTitle, type Note } from "../core/models"
import {
  DIFFICULTY_LABEL, formatRepeatLabel, kanbanDrop, type Difficulty,
  type KanbanColumn, type RepeatMode, type RepeatRule,
  type Task,
  type TaskGroups,
  type TaskPatch
} from "../core/tasks"
import { formatDate } from "../core/quick-parse"

interface TasksBoardProps {
  mode: "kanban" | "calendar"
  tasks: Task[]
  groups: TaskGroups
  doneTasks: Task[]
  notesById: Map<string, Note>
  todayStr: string
  busy: boolean
  onToggle: (noteId: string, taskId: string) => void
  onUpdate: (noteId: string, taskId: string, patch: TaskPatch) => void
  onOpenNote: (note: Note) => void
  onPickDate?: (date: string) => void
}

const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]

function addDaysStr(base: string, days: number): string {
  const [y, m, d] = base.split("-").map(Number)
  const dt = new Date(y, (m || 1) - 1, d || 1)
  dt.setDate(dt.getDate() + days)
  return formatDate(dt)
}

export default function TasksBoard({
  mode,
  tasks,
  groups,
  doneTasks,
  notesById,
  todayStr,
  busy,
  onToggle,
  onUpdate,
  onOpenNote,
  onPickDate
}: TasksBoardProps) {
  const [dragOver, setDragOver] = useState<string | null>(null)

  // Drop карточки в колонку: срок/отметка пишутся в Markdown
  // задачи теми же onUpdate/onToggle, что и кнопки.
  function dropOn(column: KanbanColumn, packed: string) {
    // 1.0.30 (Т5): пара (noteId, taskId) в drag-данных.
    const [noteId, taskId] = packed.split("\n")
    const task = [...tasks, ...doneTasks].find(
      t => t.id === taskId && t.noteId === noteId)
    if (!task || busy) return
    const drop = kanbanDrop(task, column, todayStr)
    if (drop.patch) onUpdate(task.noteId, task.id, drop.patch)
    if (drop.toggle) onToggle(task.noteId, task.id)
  }
  const [monthOffset, setMonthOffset] = useState(0)

  const tomorrowStr = useMemo(() => addDaysStr(todayStr, 1), [todayStr])

  if (mode === "kanban") {
    const columns: {
      id: KanbanColumn
      title: string
      list: Task[]
      danger?: boolean
    }[] = [
      { id: "overdue", title: "Просрочено", list: groups.overdue, danger: true },
      { id: "today", title: "Сегодня", list: groups.today },
      {
        id: "planned",
        title: "Запланировано",
        list: [...groups.soon, ...groups.later]
      },
      { id: "none", title: "Без срока", list: groups.none },
      { id: "done", title: "Выполнено", list: doneTasks.slice(0, 30) }
    ]

    return (
      <div className="kanban-board">
        {columns.map(col => (
          <div
            key={col.id}
            className={"kanban-col" + (dragOver === col.id ? " is-dragover" : "")}
            onDragOver={e => {
              if (col.id === "overdue") return
              e.preventDefault()
              setDragOver(col.id)
            }}
            onDragLeave={() => setDragOver(null)}
            onDrop={e => {
              e.preventDefault()
              setDragOver(null)
              dropOn(col.id, e.dataTransfer.getData("text/muninn-task"))
            }}
          >
            <div className="kanban-col-head">
              <strong className={col.danger && col.list.length ? "danger" : ""}>
                {col.title}
              </strong>
              <span className="badge">{col.list.length}</span>
            </div>
            <div className="kanban-col-body">
              {col.list.map(task => {
                const note = notesById.get(task.noteId)
                if (!note) return null
                return (
                  <div
                    key={task.noteId + ":" + task.id}
                    className={"kanban-card" + (task.done ? " is-done" : "")}
                    draggable={!busy}
                    onDragStart={e => {
                      e.dataTransfer.setData("text/muninn-task",
                        task.noteId + "\n" + task.id)
                      e.dataTransfer.effectAllowed = "move"
                    }}
                    onDragEnd={() => setDragOver(null)}
                  >
                    <div className="kanban-card-top">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={task.done}
                        onChange={() => onToggle(task.noteId, task.id)}
                      />
                      <button
                        type="button"
                        className={"kanban-card-title" + (task.done ? " task-done" : "")}
                        onClick={() => onOpenNote(note)}
                      >
                        {task.title || "Без текста"}
                      </button>
                    </div>
                    <div className="kanban-card-meta">
                      {task.difficulty && <span className={"gt-level l" + task.difficulty}>
                        {"●".repeat(task.difficulty)} {DIFFICULTY_LABEL[task.difficulty]}</span>}
                      {task.priority > 0 && (
                        <span className={"task-prio prio-" + task.priority}>
                          {["", "!", "!!", "!!!"][task.priority]}
                        </span>
                      )}
                      {task.due && (
                        <span
                          className="due-pill"
                          data-overdue={!task.done && task.due < todayStr}
                          data-today={!task.done && task.due === todayStr}
                        >
                          📅 {task.due.split("-").reverse().join(".")}
                        </span>
                      )}
                      {task.repeat && (
                        <span
                          className="repeat-pill"
                          title={formatRepeatLabel(task.repeat)}
                        >
                          <Repeat size={11} />
                        </span>
                      )}
                    </div>
                    <div className="kanban-card-footer">
                      <small className="muted">{noteTitle(note)}</small>
                      {!task.done && (
                        <div className="kanban-quick-moves">
                          {task.due !== todayStr && (
                            <button
                              type="button"
                              disabled={busy}
                              title="Перенести на сегодня"
                              onClick={() =>
                                onUpdate(task.noteId, task.id, { due: todayStr })
                              }
                            >
                              Сегодня
                            </button>
                          )}
                          {task.due !== tomorrowStr && (
                            <button
                              type="button"
                              disabled={busy}
                              title="Перенести на завтра"
                              onClick={() =>
                                onUpdate(task.noteId, task.id, { due: tomorrowStr })
                              }
                            >
                              Завтра
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
              {!col.list.length && (
                <small className="muted kanban-empty">Пусто</small>
              )}
            </div>
          </div>
        ))}
      </div>
    )
  }

  // Календарь на месяц
  const now = new Date()
  const viewDate = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1)
  const year = viewDate.getFullYear()
  const month = viewDate.getMonth()
  const monthTitle = viewDate.toLocaleDateString("ru-RU", {
    month: "long",
    year: "numeric"
  })

  const firstWeekday = (viewDate.getDay() + 6) % 7 // Пн = 0
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells: (string | null)[] = []
  for (let i = 0; i < firstWeekday; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(
      year + "-" +
      String(month + 1).padStart(2, "0") + "-" +
      String(d).padStart(2, "0")
    )
  }

  const byDate = new Map<string, Task[]>()
  for (const t of tasks) {
    if (!t.due) continue
    const list = byDate.get(t.due) ?? []
    list.push(t)
    byDate.set(t.due, list)
  }

  return (
    <div className="calendar-view">
      <div className="calendar-head">
        <button
          type="button"
          onClick={() => setMonthOffset(o => o - 1)}
          aria-label="Предыдущий месяц"
        >
          <ChevronLeft size={18} />
        </button>
        <strong className="calendar-month">{monthTitle}</strong>
        <button
          type="button"
          onClick={() => setMonthOffset(0)}
          disabled={monthOffset === 0}
        >
          Сегодня
        </button>
        <button
          type="button"
          onClick={() => setMonthOffset(o => o + 1)}
          aria-label="Следующий месяц"
        >
          <ChevronRight size={18} />
        </button>
      </div>

      <div className="calendar-weekdays">
        {WEEKDAYS.map(w => (
          <span key={w}>{w}</span>
        ))}
      </div>

      <div className="calendar-grid">
        {cells.map((dateStr, idx) => {
          if (!dateStr) {
            return <div key={"empty-" + idx} className="calendar-cell empty" />
          }
          const dayNum = Number(dateStr.slice(-2))
          const dayTasks = byDate.get(dateStr) ?? []
          const isToday = dateStr === todayStr
          return (
            <div
              key={dateStr}
              className={"calendar-cell" + (isToday ? " is-today" : "")}
            >
              <span className="calendar-day-head">
                <span className="calendar-day-num">{dayNum}</span>
                {onPickDate && (
                  <button
                    type="button"
                    className="calendar-add"
                    title="Новая задача на этот день"
                    aria-label="Новая задача на этот день"
                    onClick={() => onPickDate(dateStr)}
                  >
                    +
                  </button>
                )}
              </span>
              <div className="calendar-day-tasks">
                {dayTasks.map(t => {
                  const note = notesById.get(t.noteId)
                  return (
                    <div
                      key={t.id}
                      className={
                        "calendar-task" +
                        (t.done ? " is-done" : "") +
                        (!t.done && dateStr < todayStr ? " is-overdue" : "")
                      }
                    >
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={t.done}
                        onChange={() => onToggle(t.noteId, t.id)}
                      />
                      <button
                        type="button"
                        onClick={() => note && onOpenNote(note)}
                        title={t.title}
                      >
                        {t.title || "Без текста"}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {groups.none.length > 0 && (
        <div className="calendar-unscheduled">
          <h4>Без срока · {groups.none.length}</h4>
          <div className="calendar-unscheduled-list">
            {groups.none.slice(0, 12).map(t => {
              const note = notesById.get(t.noteId)
              return (
                <div key={t.id} className="calendar-unscheduled-item">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={t.done}
                    onChange={() => onToggle(t.noteId, t.id)}
                  />
                  <button
                    type="button"
                    onClick={() => note && onOpenNote(note)}
                  >
                    {t.title}
                  </button>
                  <button
                    type="button"
                    className="quick-chip"
                    disabled={busy}
                    onClick={() => onUpdate(t.noteId, t.id, { due: todayStr })}
                  >
                    На сегодня
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

export function TaskInlineEditor({
  task,
  busy,
  onSave,
  onCancel
}: {
  task: Task
  busy: boolean
  onSave: (patch: TaskPatch) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(task.title)
  const [due, setDue] = useState(task.due ?? "")
  const [priority, setPriority] = useState<0 | 1 | 2 | 3>(task.priority)
  const [repeat, setRepeat] = useState<RepeatRule | "">(task.repeat ?? "")
  const [repeatMode, setRepeatMode] =
    useState<RepeatMode>(task.repeatMode ?? "schedule")

  const [difficulty, setDifficulty] = useState<Difficulty | 0>(task.difficulty ?? 0)

  return (
    <form
      className="task-inline-edit"
      onSubmit={e => {
        e.preventDefault()
        onSave({
          title: title.trim() || task.title,
          due: due || null,
          priority,
          repeat: repeat || null,
          repeatMode: repeat ? repeatMode : null,
          difficulty: difficulty || null
        })
      }}
    >
      <input
        className="flex"
        value={title}
        onChange={e => setTitle(e.target.value)}
        placeholder="Текст задачи"
        autoFocus
      />
      <input
        type="date"
        aria-label="Срок"
        value={due}
        onChange={e => setDue(e.target.value)}
      />
      <select
        aria-label="Приоритет"
        value={priority}
        onChange={e => setPriority(Number(e.target.value) as 0 | 1 | 2 | 3)}
      >
        <option value={0}>Без приоритета</option>
        <option value={1}>! Низкий</option>
        <option value={2}>!! Средний</option>
        <option value={3}>!!! Высокий</option>
      </select>
      <select
        aria-label="Сложность"
        value={difficulty}
        onChange={e => setDifficulty(Number(e.target.value) as Difficulty | 0)}
      >
        <option value={0}>Без сложности</option>
        {([1, 2, 3] as const).map(n => <option key={n} value={n}>{DIFFICULTY_LABEL[n]}</option>)}
      </select>
      <select
        aria-label="Повтор"
        value={repeat}
        onChange={e => setRepeat(e.target.value as RepeatRule | "")}
      >
        <option value="">Без повтора</option>
        <option value="daily">Ежедневно</option>
        <option value="weekdays">По будням</option>
        <option value="weekly">Еженедельно</option>
        <option value="monthly">Ежемесячно</option>
      </select>
      {repeat && <select aria-label="Режим повтора" value={repeatMode}
        onChange={e => setRepeatMode(e.target.value as RepeatMode)}>
        <option value="schedule">По расписанию</option>
        <option value="done">После выполнения</option>
      </select>}
      <button type="submit" className="primary" disabled={busy}>
        Сохранить
      </button>
      <button type="button" onClick={onCancel}>
        Отмена
      </button>
    </form>
  )
}
