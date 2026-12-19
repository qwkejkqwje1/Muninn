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

    tasks.push({
      id: text.match(marker)?.[1].toLowerCase()
        ?? note.id + ":" + line,
      noteId: note.id,
      line,
      title: (match[2] ?? "").replace(marker, "").trim(),
      done: match[1] !== " "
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
