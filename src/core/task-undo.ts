import { markTasks, tasksFromNote } from "./tasks"

// Сохраняем лишь затронутые строки: правка соседней задачи или абзаца
// не отменяет возможность вернуть срок. UUID переживает сдвиг строки.
export type UndoRow = { id: string; before: string; after: string }
export function taskUndoRows(id: string, original: string, changed: string) {
  const before = original.split("\n")
  const after = markTasks(changed)
  const lines = after.split("\n")
  const previous = tasksFromNote({ id, body: original })
  const rows: UndoRow[] = []
  const tasks = tasksFromNote({ id, body: after })
  for (const [i, task] of tasks.entries()) {
    const old = previous[i]
    if (!old || old.line !== task.line || old.due === task.due) continue
    // Для старых строк без UUID оставляем новый маркер и после отмены.
    const marker = lines[task.line].match(/ <!-- muninn-task:[\da-f-]+ -->(?=\r?$)/i)?.[0]
    const raw = before[task.line]
    const restored = marker ? raw.replace(/(?:[ \t]*<!-- muninn-task:[\da-f-]+ -->[ \t]*)?(\r?)$/i, marker + "$1") : raw
    rows.push({ id: task.id, before: restored, after: lines[task.line] })
  }
  return { body: after, rows }
}

export function undoTaskDates(id: string, body: string, rows: UndoRow[]) {
  const current = tasksFromNote({ id, body })
  const index = new Map<string, number>()
  for (const t of current) index.set(t.id, index.has(t.id) ? -1 : t.line)
  const lines = body.split("\n")
  let restored = 0
  for (const row of rows) {
    const line = index.get(row.id)
    if (line == null || line < 0 || lines[line] !== row.after) continue
    lines[line] = row.before
    restored++
  }
  return { body: restored ? lines.join("\n") : body, restored }
}
