// Стабильные ID задач (0.3.0, Huginn): маркер HTML-комментарием в
// конце строки чекбокса. Предпросмотр Markdown его не показывает
// (skipHtml в редакторе), экспорт Obsidian сохраняет как есть,
// поэтому ID переживает round-trip.

const marker =
  /[ \t]*<!--\s*muninn-task:([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\s*-->[ \t]*$/i

export interface Task {
  id: string
  noteId: string
  line: number
  title: string
  done: boolean
  // Срок и приоритет в формате плагина Obsidian Tasks:
  // «- [ ] текст ⏫ 📅 2026-12-25». Необязательны.
  due?: string
  priority: 0 | 1 | 2 | 3
}

const DUE = /(?:📅|due::)\s*(\d{4}-\d{2}-\d{2})/u
const PRIORITY: [string, 1 | 2 | 3][] = [["🔺", 3], ["⏫", 2], ["🔼", 1]]

// Срок и приоритет вынимаются из заголовка, чтобы он читался чисто.
function splitMeta(text: string) {
  let title = text
  let due: string | undefined
  let priority: 0 | 1 | 2 | 3 = 0

  const hit = DUE.exec(title)
  if (hit) {
    due = hit[1]
    title = title.replace(DUE, "")
  }
  for (const [mark, level] of PRIORITY) {
    if (title.includes(mark)) {
      priority = Math.max(priority, level) as 1 | 2 | 3
      title = title.split(mark).join("")
    }
  }
  return { title: title.replace(/\s{2,}/g, " ").trim(), due, priority }
}

export function tasksFromNote(note: {
  id: string
  body: string
}): Task[] {
  const tasks: Task[] = []
  let fence = ""

  note.body.split("\n").forEach((raw, line) => {
    const text = raw.replace(/\r$/, "")
    const edge = /^\s*(`{3,}|~{3,})(.*)$/.exec(text)

    if (fence) {
      if (edge && edge[1].startsWith(fence) && !edge[2].trim()) {
        fence = ""
      }
      return
    }

    if (edge) {
      fence = edge[1]
      return
    }

    const match = /^\s*[-*+] \[([ xX])\](?:[ \t]+(.*))?$/.exec(text)
    if (!match) return

    const meta = splitMeta((match[2] ?? "").replace(marker, "").trim())

    tasks.push({
      id: text.match(marker)?.[1].toLowerCase()
        ?? note.id + ":" + line,
      noteId: note.id,
      line,
      title: meta.title,
      done: match[1] !== " ",
      due: meta.due,
      priority: meta.priority
    })
  })

  return tasks
}

// Миграция при записи: задачам без маркера добавляется UUID,
// существующие маркеры не трогаются, дубли внутри заметки
// перегенерируются у второго и последующих вхождений.
export function markTasks(
  body: string,
  uuid: () => string = () => crypto.randomUUID()
): string {
  const seen = new Set<string>()
  const lines = body.split("\n")

  for (const task of tasksFromNote({ id: "", body })) {
    const raw = lines[task.line].replace(/\r$/, "")
    const existing = raw.match(marker)?.[1].toLowerCase()

    if (existing && !seen.has(existing)) {
      seen.add(existing)
      continue
    }

    const next = uuid()
    seen.add(next.toLowerCase())
    lines[task.line] =
      raw.replace(marker, "").trimEnd() +
      " <!-- muninn-task:" + next + " -->" +
      (lines[task.line].endsWith("\r") ? "\r" : "")
  }

  return lines.join("\n")
}

export function toggleTask(
  note: { id: string; body: string },
  taskId: string
): string {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  if (!task) return note.body

  const lines = note.body.split("\n")
  lines[task.line] = lines[task.line].replace(
    /^(\s*[-*+] \[)([ xX])(\])/,
    (_, before, current, after) =>
      before + (current === " " ? "x" : " ") + after
  )
  return lines.join("\n")
}

// Для excerpt карточек и превью конфликтов: маркеры не должны
// светиться в обычном тексте.
export function stripTaskMarkers(body: string): string {
  const lines = body.split("\n")

  for (const task of tasksFromNote({ id: "", body })) {
    lines[task.line] = lines[task.line].replace(marker, "")
  }

  return lines.join("\n")
}

export interface TaskGroups {
  overdue: Task[]
  today: Task[]
  soon: Task[]
  later: Task[]
  none: Task[]
}

// Открытые задачи по срокам. «Скоро» — ближайшие 7 дней. Внутри
// группы: выше приоритет, затем раньше срок.
export function groupTasks(tasks: Task[], today: string, soonDays = 7): TaskGroups {
  const limit = new Date(today + "T00:00:00")
  limit.setDate(limit.getDate() + soonDays)
  const soonEnd = limit.getFullYear() + "-" +
    String(limit.getMonth() + 1).padStart(2, "0") + "-" +
    String(limit.getDate()).padStart(2, "0")

  const groups: TaskGroups = { overdue: [], today: [], soon: [], later: [], none: [] }
  for (const task of tasks) {
    if (task.done) continue
    if (!task.due) groups.none.push(task)
    else if (task.due < today) groups.overdue.push(task)
    else if (task.due === today) groups.today.push(task)
    else if (task.due <= soonEnd) groups.soon.push(task)
    else groups.later.push(task)
  }
  const order = (a: Task, b: Task) =>
    b.priority - a.priority || (a.due ?? "").localeCompare(b.due ?? "")
  for (const list of Object.values(groups)) list.sort(order)
  return groups
}
