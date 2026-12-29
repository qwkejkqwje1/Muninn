import { useState, useEffect, useMemo } from "react"
import { useDailyReminder } from "./use-daily-reminder"
import { taskUndoRows, undoTaskDates, type UndoRow } from "../core/task-undo"
import { newNote, tasksFromNote } from "../core/models"
import { sortNotes } from "../core/note-display"
import { formatDate } from "../core/quick-parse"
import {
  notesForTasks, groupTasks, taskReminderText,
  toggleTask as toggleTaskBody, type TaskPatch,
  updateTask as updateTaskBody, deleteTask as deleteTaskBody,
  appendTaskToBody, appendSubtask, rescheduleOverdueInNote, TASKS_FOLDER
} from "../core/tasks"
import { useVaultStore } from "./sync/use-vault-store"
import { useNotesIndex } from "./use-notes-index"
import { useToast } from "./use-toast"

// Задачи из заметок: выборки, «сегодня» и правки строк.
type Deps =
  Pick<ReturnType<typeof useNotesIndex>,
    "active"> &
  Pick<ReturnType<typeof useVaultStore>,
    "run" | "change"> &
  Pick<ReturnType<typeof useToast>,
    "setToast">

export function useTasks({
  active, run, change, setToast
}: Deps) {
  const [taskFilter, setTaskFilter] = useState<
    "all" | "today" | "overdue" | "upcoming" | "none" | "priority" | "done"
  >("all")
  const [tasksView, setTasksView] = useState<
    "list" | "kanban" | "calendar" | "chronicle">(() => {
    const v = localStorage.getItem("muninn.tasksView")
    return v === "kanban" || v === "calendar" || v === "chronicle"
      ? v : "list"
  })
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null)
  const [inlineTaskDraft, setInlineTaskDraft] = useState<Record<string, string>>({})
  const [showDoneTasks, setShowDoneTasks] = useState(false)
  // Чек-листы импорта/шаблонов в задачах: по умолчанию скрыты.
  const [showImportChecklists, setShowImportChecklists] = useState(
    () => localStorage.getItem("muninn.showImportChecklists") === "1"
  )
  useEffect(() => {
    localStorage.setItem(
      "muninn.showImportChecklists", showImportChecklists ? "1" : "0")
  }, [showImportChecklists])

  useEffect(() => {
    localStorage.setItem("muninn.tasksView", tasksView)
  }, [tasksView])

  const tasks = useMemo(() => {
    // Сортируем заметки по дате создания (сначала новые), сохраняя
    // точный порядок строк внутри каждого чеклиста (например, из Keep).
    const ordered = sortNotes(
      notesForTasks(active, showImportChecklists), {
        field: "created",
        dir: "desc",
        pinnedFirst: true
      })
    return ordered.flatMap(tasksFromNote)
  }, [active, showImportChecklists])

  const openTasks = useMemo(
    () => tasks.filter(t => !t.done),
    [tasks]
  )

  const doneTasks = useMemo(
    () => tasks.filter(t => t.done),
    [tasks]
  )

  // Дата обновляется в полночь, а не только при перерисовке: иначе
  // приложение, оставленное открытым на ночь, продолжает считать
  // «Сегодня» и «Просрочено» по вчерашней дате.
  const [todayStr, setTodayStr] = useState(() => formatDate(new Date()))
  useEffect(() => {
    let timer = 0
    const tick = () => {
      const next = formatDate(new Date())
      setTodayStr(prev => (prev === next ? prev : next))
      // Следующая полночь по местному времени.
      const now = new Date()
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      timer = window.setTimeout(tick, Math.max(1000, midnight.getTime() - now.getTime() + 250))
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [])

  const taskGroups = useMemo(
    () => groupTasks(tasks, todayStr),
    [tasks, todayStr]
  )

  // Напоминание о задачах при открытии: один тост в день на
  // устройстве, честно внутри приложения — фоновых push нет.
  useDailyReminder(todayStr, taskReminderText(taskGroups), setToast)

  useEffect(() => {
    const urgent = taskGroups.overdue.length + taskGroups.today.length
    document.title = urgent > 0 ? `(${urgent}) Muninn` : "Muninn"
    return () => {
      document.title = "Muninn"
    }
  }, [taskGroups.overdue.length, taskGroups.today.length])

  function toggleTask(noteId: string, taskId: string) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: toggleTaskBody(n, taskId, todayStr),
                updated: Date.now()
              }
            : n
        )
      }))
    )
  }

  function editTask(noteId: string, taskId: string, update: TaskPatch) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: updateTaskBody(n, taskId, update),
                updated: Date.now()
              }
            : n
        )
      }))
    )
    setEditingTaskId(null)
  }

  function removeTask(
    noteId: string, taskId: string,
    mode: "block" | "keep-children" = "block"
  ) {
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: deleteTaskBody(n, taskId, mode),
                updated: Date.now()
              }
            : n
        )
      }))
    )
  }

  function addTaskToNote(noteId: string, rawText: string) {
    const clean = rawText.trim()
    if (!clean) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          n.id === noteId
            ? {
                ...n,
                body: appendTaskToBody(n.body, clean),
                updated: Date.now()
              }
            : n
        )
      }))
    )
    setInlineTaskDraft(prev => ({ ...prev, [noteId]: "" }))
  }

  function addSubtask(noteId: string, taskId: string, raw: string) {
    run(change(v => ({
      ...v,
      notes: v.notes.map(n => n.id === noteId
        ? { ...n, body: appendSubtask(n, taskId, raw), updated: Date.now() } : n)
    })))
  }

  // Список задач — обычная заметка в папке «Задачи».
  function updateList(id: string, patch: { title?: string; deleted?: boolean }) {
    run(change(v => ({
      ...v,
      notes: v.notes.map(n => n.id === id ? { ...n, ...patch, updated: Date.now() } : n)
    })))
  }

  function createList(name: string, folder = TASKS_FOLDER, body = ""): string {
    const note = { ...newNote(body), title: name.trim().slice(0, 300), folder }
    run(change(v => ({ ...v, notes: [note, ...v.notes] })))
    return note.id
  }

  // 1.0.32 (Т7): перенос только видимых просроченных (tasks уже
  // отфильтрованы от чек-листов импорта/шаблонов), с отменой.
  function rescheduleAllOverdue() {
    const visible = new Map<string, Set<string>>()
    for (const t of taskGroups.overdue) {
      const set = visible.get(t.noteId) ?? new Set<string>()
      set.add(t.id)
      visible.set(t.noteId, set)
    }
    if (!visible.size) return
    const before = new Map<string, UndoRow[]>()
    let totalMoved = 0
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n => {
          const ids = visible.get(n.id)
          if (!ids || n.deleted || n.archived) return n
          const res = rescheduleOverdueInNote(n, todayStr, ids)
          if (!res.moved) return n
          const undo = taskUndoRows(n.id, n.body, res.body)
          before.set(n.id, undo.rows)
          totalMoved += res.moved
          return { ...n, body: undo.body, updated: Date.now() }
        })
      }))
    )
    setToast({
      text: `Просроченные задачи перенесены на сегодня (${totalMoved || taskGroups.overdue.length})`,
      undo: () => {
        let restored = 0
        run(change(v => ({
          ...v,
          notes: v.notes.map(n => {
            const rows = before.get(n.id)
            if (!rows || n.deleted || n.archived) return n
            const result = undoTaskDates(n.id, n.body, rows)
            restored += result.restored
            return result.restored ? { ...n, body: result.body, updated: Date.now() } : n
          })
        })))
        if (restored < totalMoved) setToast({ text:
          `Возвращено сроков: ${restored}. Изменённые или удалённые задачи пропущены.` })
      }
    })
  }

  return {
    taskFilter,
    setTaskFilter,
    tasksView,
    setTasksView,
    editingTaskId,
    setEditingTaskId,
    inlineTaskDraft,
    setInlineTaskDraft,
    showDoneTasks,
    setShowDoneTasks,
    showImportChecklists,
    setShowImportChecklists,
    tasks,
    openTasks,
    doneTasks,
    todayStr,
    taskGroups,
    toggleTask,
    editTask,
    removeTask,
    addTaskToNote,
    addSubtask,
    createList,
    updateList,
    rescheduleAllOverdue
  }
}
