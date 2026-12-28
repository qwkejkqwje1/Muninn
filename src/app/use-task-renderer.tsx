import { Repeat, Pencil, Trash2 } from "lucide-react"
import { tasksFromNote, noteTitle } from "../core/models"
import { DIFFICULTY_LABEL, formatRepeatLabel } from "../core/tasks"
import { TaskInlineEditor } from "./lazy-views"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"
import { useNotesIndex } from "./use-notes-index"
import { useTasks } from "./use-tasks"

// Строка задачи — общая для «Задач» и обзора дня.
type Deps =
  Pick<ReturnType<typeof useNotesIndex>,
    "notesById"> &
  Pick<ReturnType<typeof useTasks>,
    "editingTaskId" | "editTask" | "setEditingTaskId" | "todayStr" |
    "toggleTask" | "removeTask"> &
  Pick<ReturnType<typeof useVaultStore>,
    "busy"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "openEditor" | "openNote">

export function useTaskRenderer({
  notesById, editingTaskId, busy, editTask, setEditingTaskId, todayStr,
  toggleTask, openEditor, removeTask, openNote
}: Deps) {
  function renderTask(
    task: ReturnType<typeof tasksFromNote>[number]
  ) {
    const note = notesById.get(task.noteId)

    if (!note) return null

    if (editingTaskId === task.id) {
      return (
        <TaskInlineEditor
          key={task.id}
          task={task}
          busy={busy}
          onSave={update => editTask(task.noteId, task.id, update)}
          onCancel={() => setEditingTaskId(null)}
        />
      )
    }

    const isOverdue = !task.done && Boolean(task.due && task.due < todayStr)
    const isToday = !task.done && task.due === todayStr

    return (
      <div className={"task" + (task.done ? " is-done" : "")} key={task.id}>
        <input
          type="checkbox"
          disabled={busy}
          checked={task.done}
          onChange={() => toggleTask(
            task.noteId,
            task.id
          )}
        />

        <button
          className={"task-title" + (task.done ? " task-done" : "")}
          onClick={() => openEditor(note)}
        >
          {task.title || "Без текста"}
        </button>

        <div className="task-meta">
          {task.difficulty && (
            <span className="repeat-pill">{DIFFICULTY_LABEL[task.difficulty]}</span>
          )}
          {task.priority > 0 && (
            <span
              className={"task-prio prio-" + task.priority}
              title="Приоритет"
            >
              {["", "!", "!!", "!!!"][task.priority]}
            </span>
          )}
          {task.repeat && (
            <span
              className="repeat-pill"
              title={"Повтор: " + formatRepeatLabel(task.repeat)}
            >
              <Repeat size={11} />
              {formatRepeatLabel(task.repeat)}
            </span>
          )}
          {task.due && (
            <span
              className="due-pill"
              data-overdue={isOverdue}
              data-today={isToday}
            >
              📅 {isToday ? "Сегодня" : task.due.split("-").reverse().join(".")}
            </span>
          )}
          <button
            type="button"
            className="task-edit-btn"
            title="Изменить задачу"
            aria-label="Изменить задачу"
            onClick={() => setEditingTaskId(task.id)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="task-edit-btn"
            title="Удалить задачу"
            aria-label="Удалить задачу"
            onClick={() => removeTask(task.noteId, task.id)}
          >
            <Trash2 size={13} />
          </button>
          <button
            type="button"
            className="task-note-link"
            title={"Открыть заметку: " + noteTitle(note)}
            onClick={() => openNote(note)}
          >
            {noteTitle(note)}
          </button>
        </div>
      </div>
    )
  }

  return {
    renderTask
  }
}
