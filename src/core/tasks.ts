// Стабильные ID задач (0.3.0, Huginn): маркер HTML-комментарием в
// конце строки чекбокса. Предпросмотр Markdown его не показывает
// (skipHtml в редакторе), экспорт Obsidian сохраняет как есть,
// поэтому ID переживает round-trip.

const marker =
  /[ \t]*<!--\s*muninn-task:([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\s*-->[ \t]*$/i

// 1.0.31 (Т3): серия повторяющейся задачи — отдельный комментарий
// ПЕРЕД маркером задачи: <!-- muninn-series:UUID --> <!-- muninn-task:UUID -->
// Старый клиент маркер задачи в конце строки по-прежнему видит, а
// комментарий серии для него — просто текст заголовка: при правке
// задачи он переписывает строку из заголовка и серию не стирает
// (проверено тестом сохранности в wave131.test.ts).
const seriesMarker =
  /[ \t]*<!--\s*muninn-series:([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\s*-->/i
export const seriesComment = (id: string) =>
  "<!-- muninn-series:" + id + " -->"

export type RepeatRule = "daily" | "weekdays" | "weekly" | "monthly"
// 1.0.32 (Т4): режим повтора. schedule — от планового срока
// (просроченная еженедельная не сдвигает день недели), done —
// от дня фактического выполнения.
export type RepeatMode = "schedule" | "done"
// Якорь ежемесячного повтора и режим — отдельным комментарием
// рядом с серией: <!-- muninn-repeat:anchor=31,mode=schedule -->
const repeatMarker =
  /[ \t]*<!--\s*muninn-repeat:([^>]*?)-->/i
export const repeatComment = (anchor?: number, mode?: RepeatMode) =>
  "<!-- muninn-repeat:" +
  [anchor ? "anchor=" + anchor : "", mode ? "mode=" + mode : ""]
    .filter(Boolean).join(",") + " -->"
function parseRepeatMarker(text: string) {
  const raw = text.match(repeatMarker)?.[1] ?? ""
  const anchor = Number(/anchor=(\d{1,2})/.exec(raw)?.[1])
  const mode = /mode=(schedule|done)/.exec(raw)?.[1] as
    RepeatMode | undefined
  return {
    anchor: anchor >= 1 && anchor <= 31 ? anchor : undefined,
    mode
  }
}
// Реальная календарная дата, а не только форма строки (Т4).
export function isValidDateStr(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const [y, mo, d] = m.slice(1).map(Number)
  const dt = new Date(y, mo - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 &&
    dt.getDate() === d
}

export interface Task {
  id: string
  noteId: string
  line: number
  title: string
  done: boolean
  // Срок, приоритет и повтор в формате плагина Obsidian Tasks:
  // «- [ ] текст ⏫ 📅 2026-12-25 🔁 weekly». Необязательны.
  due?: string
  priority: 0 | 1 | 2 | 3
  repeat?: RepeatRule
  difficulty?: Difficulty
  added?: string
  completed?: string
  sub?: boolean
  seriesId?: string
  repeatAnchor?: number
  repeatMode?: RepeatMode
}

export type Difficulty = 1 | 2 | 3
export const DIFFICULTY_LABEL = { 1: "Лёгкая", 2: "Средняя", 3: "Сложная" } as const
export const TASKS_FOLDER = "Задачи"
const DIFFICULTY = /(?<!\S)#сложность\/([123])(?!\S)/u
// Obsidian Tasks понимает только правила, начинающиеся с every.
const REPEAT_TEXT: Record<RepeatRule, string> = {
  daily: "every day", weekdays: "every weekday",
  weekly: "every week", monthly: "every month"
}

// Конец блока задачи: строки ниже с большим отступом — подзадачи и описание.
function blockEnd(lines: string[], start: number): number {
  const indent = (s: string) => s.length - s.trimStart().length
  let end = start + 1
  while (end < lines.length && lines[end].trim() &&
    indent(lines[end]) > indent(lines[start])) end++
  return end
}

const ADDED = /\s*➕\s*(\d{4}-\d{2}-\d{2})/u
const DONE = /\s*✅\s*(\d{4}-\d{2}-\d{2})/u
const localDay = () => new Date().toLocaleDateString("sv-SE")
const DUE = /(?:📅|due::)\s*(\d{4}-\d{2}-\d{2})/u
const PRIORITY: [string, 1 | 2 | 3][] = [["🔺", 3], ["⏫", 2], ["🔼", 1]]
const REPEAT = /🔁\s*(every\s+weekday|weekdays|по\s+будням|every\s+day|daily|каждый\s+день|ежедневно|every\s+week|weekly|каждую\s+неделю|еженедельно|every\s+month|monthly|каждый\s+месяц|ежемесячно)/iu

function parseRepeatToken(raw: string): RepeatRule | undefined {
  const s = raw.toLowerCase().replace(/\s+/g, " ").trim()
  if (s === "daily" || s === "every day" || s === "каждый день" || s === "ежедневно") {
    return "daily"
  }
  if (s === "weekdays" || s === "every weekday" || s === "по будням") {
    return "weekdays"
  }
  if (s === "weekly" || s === "every week" || s === "каждую неделю" || s === "еженедельно") {
    return "weekly"
  }
  if (s === "monthly" || s === "every month" || s === "каждый месяц" || s === "ежемесячно") {
    return "monthly"
  }
  return undefined
}

export function formatRepeatLabel(rule: RepeatRule): string {
  switch (rule) {
    case "daily": return "Ежедневно"
    case "weekdays": return "По будням"
    case "weekly": return "Еженедельно"
    case "monthly": return "Ежемесячно"
  }
}

export function nextRepeatDate(
  baseDate: string, rule: RepeatRule, anchor?: number
): string {
  const [y, m, d] = baseDate.split("-").map(Number)
  const dt = new Date(y, (m || 1) - 1, d || 1)
  if (rule === "daily") {
    dt.setDate(dt.getDate() + 1)
  } else if (rule === "weekdays") {
    dt.setDate(dt.getDate() + 1)
    while (dt.getDay() === 0 || dt.getDay() === 6) {
      dt.setDate(dt.getDate() + 1)
    }
  } else if (rule === "weekly") {
    dt.setDate(dt.getDate() + 7)
  } else if (rule === "monthly") {
    // 1.0.32 (Т4): якорь дня месяца не сползает: 31 янв -> 28 фев
    // -> 31 мар, а не 28 мар. Без якоря — день базовой даты.
    const day = anchor ?? dt.getDate()
    const first = new Date(dt.getFullYear(), dt.getMonth() + 1, 1)
    const lastDay = new Date(
      first.getFullYear(), first.getMonth() + 1, 0).getDate()
    return first.getFullYear() + "-" +
      String(first.getMonth() + 1).padStart(2, "0") + "-" +
      String(Math.min(day, lastDay)).padStart(2, "0")
  }
  return (
    dt.getFullYear() + "-" +
    String(dt.getMonth() + 1).padStart(2, "0") + "-" +
    String(dt.getDate()).padStart(2, "0")
  )
}

// Первый срок строго после выполнения. Сразу переходим к нужному
// периоду: число пропущенных лет не влияет на стоимость расчёта.
function nextOccurrence(
  task: Task & { repeat: RepeatRule }, today: string, anchor?: number
): string {
  const { due, repeat } = task
  if (task.repeatMode === "done" || !due) return nextRepeatDate(today, repeat)
  if (due >= today) return nextRepeatDate(due, repeat, anchor)
  if (repeat === "monthly") {
    // В текущем месяце плановая дата может ещё не наступить.
    const first = new Date(today.slice(0, 7) + "-01T00:00:00Z")
    first.setUTCMonth(first.getUTCMonth() - 1)
    const candidate = nextRepeatDate(first.toISOString().slice(0, 10), repeat, anchor)
    return candidate > today ? candidate : nextRepeatDate(today, repeat, anchor)
  }
  if (repeat === "weekly") {
    // Считаем календарные дни, не локальные интервалы с переходами DST.
    const day = 86_400_000
    const elapsed = (Date.parse(today) - Date.parse(due)) / day
    const delta = 7 - elapsed % 7
    return new Date(Date.parse(today) + delta * day).toISOString().slice(0, 10)
  }
  return nextRepeatDate(today, repeat)
}

// Срок, приоритет и повтор вынимаются из заголовка, чтобы он читался чисто.
function splitMeta(text: string) {
  let title = text
  let due: string | undefined
  let priority: 0 | 1 | 2 | 3 = 0
  let repeat: RepeatRule | undefined

  const addedRaw = ADDED.exec(title)?.[1]
  const completedRaw = DONE.exec(title)?.[1]
  const added = addedRaw && isValidDateStr(addedRaw) ? addedRaw : undefined
  const completed = completedRaw && isValidDateStr(completedRaw)
    ? completedRaw : undefined
  title = title.replace(ADDED, "").replace(DONE, "")
  const level = DIFFICULTY.exec(title)
  const difficulty = level ? Number(level[1]) as Difficulty : undefined
  if (level) title = title.replace(DIFFICULTY, "")

  const hit = DUE.exec(title)
  if (hit) {
    // Невозможная дата (2027-02-30) сроком не считается.
    if (isValidDateStr(hit[1])) due = hit[1]
    title = title.replace(DUE, "")
  }
  const repHit = REPEAT.exec(title)
  if (repHit) {
    repeat = parseRepeatToken(repHit[1])
    title = title.replace(REPEAT, "")
  }
  for (const [mark, level] of PRIORITY) {
    if (title.includes(mark)) {
      priority = Math.max(priority, level) as 1 | 2 | 3
      title = title.split(mark).join("")
    }
  }
  return { title: title.replace(/\s{2,}/g, " ").trim(), due, priority, repeat, difficulty, added, completed }
}

// Кэш по идентичности заметки: список задач пересчитывался на
// каждую правку по всем заметкам. Заметки неизменяемы (patch —
// новый объект), но body и id всё равно сверяются, чтобы мутация
// того же объекта не отдавала устаревшие задачи. Возвращается тот
// же массив: вызывающие его не мутируют (flatMap/filter/map).
const tasksCache = new WeakMap<
  { id: string; body: string },
  { id: string; body: string; tasks: Task[] }
>()

export function tasksFromNote(note: {
  id: string
  body: string
}): Task[] {
  const cached = tasksCache.get(note)
  if (cached && cached.id === note.id && cached.body === note.body)
    return cached.tasks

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

    const seriesId = text.match(seriesMarker)?.[1].toLowerCase()
    const rep = parseRepeatMarker(text)
    const meta = splitMeta((match[2] ?? "")
      .replace(marker, "").replace(seriesMarker, "")
      .replace(repeatMarker, "")
      .replace(repeatMarker, "").trim())

    tasks.push({
      id: text.match(marker)?.[1].toLowerCase()
        ?? note.id + ":" + line,
      noteId: note.id,
      line,
      title: meta.title,
      done: match[1] !== " ",
      due: meta.due,
      priority: meta.priority,
      repeat: meta.repeat,
      difficulty: meta.difficulty,
      added: meta.added,
      completed: meta.completed,
      sub: /^\s/.test(match[0]),
      ...(seriesId ? { seriesId } : {}),
      ...(rep.anchor ? { repeatAnchor: rep.anchor } : {}),
      ...(rep.mode ? { repeatMode: rep.mode } : {})
    })
  })

  tasksCache.set(note, { id: note.id, body: note.body, tasks })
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
    // Общая серия — норма для разных экземпляров. Разделять нужно
    // только копию строки с тем же идентификатором самой задачи.
    if (existing && !seen.has(existing)) {
      seen.add(existing)
      continue
    }
    const line = existing && task.seriesId
      ? raw.replace(seriesMarker, " " + seriesComment(uuid()))
      : raw

    const next = uuid()
    seen.add(next.toLowerCase())
    lines[task.line] =
      line.replace(marker, "").trimEnd() +
      " <!-- muninn-task:" + next + " -->" +
      (lines[task.line].endsWith("\r") ? "\r" : "")
  }

  return lines.join("\n")
}

function buildTaskLine(
  prefix: string,
  checked: boolean,
  title: string,
  priority: 0 | 1 | 2 | 3,
  due: string | undefined,
  repeat: RepeatRule | undefined,
  markerSuffix: string,
  difficulty?: Difficulty
): string {
  const parts = [title.trim()]
  if (difficulty) parts.push("#сложность/" + difficulty)
  if (priority === 1) parts.push("🔼")
  else if (priority === 2) parts.push("⏫")
  else if (priority === 3) parts.push("🔺")
  if (due) parts.push("📅 " + due)
  if (repeat) parts.push("🔁 " + REPEAT_TEXT[repeat])
  return `${prefix}[${checked ? "x" : " "}] ${parts.filter(Boolean).join(" ")}${markerSuffix}`
}

export function toggleTask(
  note: { id: string; body: string },
  taskId: string,
  today?: string,
  uuid: () => string = () => crypto.randomUUID()
): string {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  if (!task) return note.body

  const lines = note.body.split("\n")
  const rawLine = lines[task.line]
  const cr = rawLine.endsWith("\r") ? "\r" : ""
  const cleanLine = rawLine.replace(/\r$/, "")

  lines[task.line] = cleanLine.replace(
    /^(\s*[-*+] \[)([ xX])(\])/,
    (_, before, current, after) =>
      before + (current === " " ? "x" : " ") + after
  ) + cr
  // Дата завершения ставится при отметке и убирается при снятии.
  const stamp = task.done ? "" : " ✅ " + (today ?? localDay())
  const text = lines[task.line].slice(0, lines[task.line].length - cr.length).replace(DONE, "")
  const tail = marker.exec(text)?.[0] ?? ""
  // 1.0.31 (Т3): существующей повторяющейся задаче серия
  // назначается при первом выполнении, по названию не объединяем.
  const seriesId = task.seriesId ??
    (!task.done && task.repeat ? uuid().toLowerCase() : undefined)
  const seriesTail = seriesId ? " " + seriesComment(seriesId) : ""
  // Якорь ежемесячного повтора фиксируем при первом выполнении.
  const anchor = task.repeatAnchor ??
    (task.repeat === "monthly" && task.due
      ? Number(task.due.slice(8, 10)) : undefined)
  const repeatTail = task.repeat && (anchor || task.repeatMode)
    ? " " + repeatComment(anchor, task.repeatMode) : ""
  const withoutSeries = text.replace(seriesMarker, "")
    .replace(repeatMarker, "")
  const tailAt = withoutSeries.length - tail.length
  lines[task.line] = withoutSeries.slice(0, tailAt) +
    stamp + repeatTail + seriesTail + tail + cr

  // Если завершена повторяющаяся задача — создаём следующий экземпляр
  if (!task.done && task.repeat) {
    const now = new Date()
    const fallbackToday =
      today ??
      now.getFullYear() + "-" +
      String(now.getMonth() + 1).padStart(2, "0") + "-" +
      String(now.getDate()).padStart(2, "0")
    // 1.0.32 (Т4): schedule — следующий срок от планового,
    // пропущенные периоды не копятся и день не сдвигается;
    // done — от дня выполнения, как раньше.
    const nextDue = nextOccurrence({ ...task, repeat: task.repeat }, fallbackToday, anchor)
    const prefixMatch = /^(\s*[-*+]\s+)\[/.exec(cleanLine)
    const prefix = prefixMatch ? prefixMatch[1] : "- "
    const nextLine =
      buildTaskLine(prefix, false, task.title, task.priority, nextDue, task.repeat,
        " ➕ " + (today ?? localDay()) +
        (anchor || task.repeatMode
          ? " " + repeatComment(anchor, task.repeatMode) : "") +
        (seriesId ? " " + seriesComment(seriesId) : ""), task.difficulty) +
      cr
    // Не дублировать после «выполнить → снять → выполнить» и при
    // повторной доставке операции: следующий экземпляр той же
    // серии с тем же сроком уже есть. Одноимённые чужие серии
    // (Т3) друг друга не блокируют. Без серии (старый формат
    // в полёте) — прежняя проверка по названию.
    const exists = tasksFromNote(note).some(t => !t.done &&
      (seriesId
        ? t.seriesId === seriesId && t.due === nextDue
        : t.title === task.title && t.repeat === task.repeat &&
          t.due === nextDue))
    if (!exists) lines.splice(blockEnd(lines, task.line), 0, nextLine)
  }

  return lines.join("\n")
}

// 1.0.30 (Т1): единое выполнение из редактора — та же операция,
// что из списка/канбана/виджета: дата завершения и следующий
// повтор. Работает по номеру строки текущего черновика.
export function toggleTaskAtLine(
  body: string, line: number, today?: string
): string {
  const task = tasksFromNote({ id: "", body }).find(t => t.line === line)
  if (!task) return body
  return toggleTask({ id: "", body }, task.id, today)
}

export interface TaskPatch {
  title?: string
  due?: string | null
  priority?: 0 | 1 | 2 | 3
  repeat?: RepeatRule | null
  repeatMode?: RepeatMode | null
  difficulty?: Difficulty | null
}

// Редактирование текста, срока, приоритета и повтора задачи
// прямо из экрана «Задачи» без потери её UUID-маркера.
export function updateTask(
  note: { id: string; body: string },
  taskId: string,
  patch: TaskPatch,
  uuid: () => string = () => crypto.randomUUID()
): string {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  if (!task) return note.body

  const lines = note.body.split("\n")
  lines[task.line] = renderTaskEdit(lines[task.line], task, patch, uuid)
  return lines.join("\n")
}

// Общая сериализация одиночной и пакетной правок без повторного разбора заметки.
function renderTaskEdit(
  rawLine: string, task: Task, patch: TaskPatch,
  uuid: () => string = () => crypto.randomUUID()
): string {
  const cr = rawLine.endsWith("\r") ? "\r" : ""
  const cleanLine = rawLine.replace(/\r$/, "")

  const prefixMatch = /^(\s*[-*+]\s+)\[/.exec(cleanLine)
  const prefix = prefixMatch ? prefixMatch[1] : "- "
  const markerMatch = cleanLine.match(marker)
  const markerSuffix = markerMatch ? " " + markerMatch[0].trim() : ""
  const seriesMatch = cleanLine.match(seriesMarker)

  const nextTitle = patch.title !== undefined ? patch.title : task.title
  const nextDue = patch.due === undefined ? task.due : (patch.due || undefined)
  const nextPriority = patch.priority !== undefined ? patch.priority : task.priority
  const nextRepeat =
    patch.repeat === undefined ? task.repeat : (patch.repeat || undefined)
  const nextMode = patch.repeatMode === undefined
    ? task.repeatMode : (patch.repeatMode || undefined)
  const nextAnchor = nextRepeat === "monthly"
    ? (patch.due ? Number(nextDue?.slice(8, 10)) || task.repeatAnchor
      : task.repeatAnchor ??
        (nextDue ? Number(nextDue.slice(8, 10)) : undefined))
    : undefined

  return buildTaskLine(
      prefix,
      task.done,
      nextTitle,
      nextPriority,
      nextDue,
      nextRepeat,
      (task.added ? " ➕ " + task.added : "") +
        (task.completed ? " ✅ " + task.completed : "") +
        // 1.0.31 (Т3): серия сохраняется при правке; повторяющейся
        // задаче без серии назначается при первой правке.
        (nextRepeat && (nextAnchor || nextMode)
          ? " " + repeatComment(nextAnchor, nextMode) : "") +
        (seriesMatch
          ? " " + seriesMatch[0].trim()
          : nextRepeat ? " " + seriesComment(uuid().toLowerCase()) : "") +
        markerSuffix,
      patch.difficulty === undefined ? task.difficulty : (patch.difficulty || undefined)
    ) + cr
}

// 1.0.32 (Т6): блок задачи — подзадачи и описание с отступом.
export function taskBlockInfo(
  note: { id: string; body: string }, taskId: string
): { childLines: number; childTasks: number } {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  if (!task) return { childLines: 0, childTasks: 0 }
  const lines = note.body.split("\n")
  const end = blockEnd(lines, task.line)
  const childTasks = tasksFromNote(note).filter(
    t => t.line > task.line && t.line < end).length
  return { childLines: end - task.line - 1, childTasks }
}

export function deleteTask(
  note: { id: string; body: string },
  taskId: string,
  mode: "block" | "keep-children" = "block"
): string {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  if (!task) return note.body
  const lines = note.body.split("\n")
  const end = blockEnd(lines, task.line)
  if (mode === "keep-children" && end > task.line + 1) {
    // Дети поднимаются на уровень родителя: снимаем один уровень
    // отступа (разницу с первой дочерней строкой, минимум 2 пробела
    // или один таб), текст описания сохраняется.
    const indentOf = (s: string) => /^\s*/.exec(s)?.[0] ?? ""
    const parentIndent = indentOf(lines[task.line])
    const childIndent = indentOf(lines[task.line + 1])
    const strip = childIndent.startsWith(parentIndent)
      ? childIndent.slice(parentIndent.length) : "  "
    const kept = lines.slice(task.line + 1, end).map(line =>
      line.startsWith(parentIndent + strip)
        ? parentIndent + line.slice(parentIndent.length + strip.length)
        : line.startsWith(strip) ? line.slice(strip.length) : line)
    lines.splice(task.line, end - task.line, ...kept)
  } else {
    lines.splice(task.line, end - task.line)
  }
  return lines.join("\n")
}

export function appendTaskToBody(body: string, title: string): string {
  const clean = title.replace(/\r?\n+/g, " ").trim()
  if (!clean) return body
  const prefix = body.trimEnd()
  return prefix ? `${prefix}\n- [ ] ${clean} ➕ ${localDay()}` : `- [ ] ${clean} ➕ ${localDay()}`
}

export function rescheduleOverdueInNote(
  note: { id: string; body: string },
  today: string,
  onlyIds?: ReadonlySet<string>
): { body: string; moved: number } {
  // 1.0.32 (Т7): массовый перенос трогает только видимые задачи.
  const overdue = tasksFromNote(note).filter(
    t => !t.done && t.due && t.due < today &&
      (!onlyIds || onlyIds.has(t.id))
  )
  if (!overdue.length) return { body: note.body, moved: 0 }
  const lines = note.body.split("\n")
  for (const t of overdue) {
    lines[t.line] = renderTaskEdit(lines[t.line], t, { due: today })
  }
  return { body: lines.join("\n"), moved: overdue.length }
}

// Для excerpt карточек и превью конфликтов: маркеры не должны
// светиться в обычном тексте.
export function stripTaskMarkers(body: string): string {
  const lines = body.split("\n")

  for (const task of tasksFromNote({ id: "", body })) {
    lines[task.line] = lines[task.line]
      .replace(marker, "").replace(seriesMarker, "")
  }

  return lines.join("\n")
}

// Задачи vs чек-листы (0.6.40): чекбоксы заметок из «Импорт»,
// «Импорт/*» (чек-листы Google Keep и прочих импортов) и «Шаблоны»
// не попадают в «Задачи» — это списки внутри заметок, а не дела.
// Данные не трогаем: перенос заметки в обычную папку возвращает
// её пункты в задачи, а тумблер в UI задач показывает их обратно.
export function isChecklistFolder(folder: string): boolean {
  const clean = (folder || "").trim().replace(/^\/+|\/+$/g, "")
  return clean === "Импорт" ||
    clean.startsWith("Импорт/") ||
    clean === "Шаблоны"
}

export function notesForTasks<T extends { folder: string }>(
  notes: T[],
  includeChecklists: boolean
): T[] {
  return includeChecklists
    ? notes
    : notes.filter(note => !isChecklistFolder(note.folder))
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

export type KanbanColumn = "overdue" | "today" | "planned" | "none" | "done"

export interface KanbanDrop {
  patch?: TaskPatch
  toggle?: boolean
}

// Перетаскивание карточки канбана (0.9): колонка задаёт срок или
// отметку, текст задачи в Markdown остаётся источником правды.
// «Просрочено» целью не бывает — туда нельзя запланировать; drop
// туда ничего не делает. «Запланировано» — завтра, если срок не
// уже в будущем; «Без срока» снимает срок; «Выполнено» отмечает,
// обратное перетаскивание выполненной снимает отметку и ставит срок.
export function kanbanDrop(
  task: Task, column: KanbanColumn, today: string
): KanbanDrop {
  if (column === "overdue") return {}
  if (column === "done") return task.done ? {} : { toggle: true }
  const tomorrow = nextRepeatDate(today, "daily")
  const due = column === "today" ? today
    : column === "planned"
      ? (task.due && task.due > today ? task.due : tomorrow)
      : null
  const patch: TaskPatch = {}
  if ((task.due ?? null) !== due) patch.due = due
  return {
    ...(Object.keys(patch).length ? { patch } : {}),
    ...(task.done ? { toggle: true } : {})
  }
}

// Напоминание о задачах при открытии (0.9): честно внутри
// приложения, фоновых push нет и не обещаем. Текст для тоста
// один раз в день на устройстве (метку дня ставит вызывающий).
export function taskReminderText(
  groups: TaskGroups
): string | null {
  const overdue = groups.overdue.length
  const today = groups.today.length
  if (!overdue && !today) return null
  const parts: string[] = []
  if (overdue) parts.push(`просрочено: ${overdue}`)
  if (today) parts.push(`на сегодня: ${today}`)
  return "Задачи — " + parts.join(", ")
}

// Подзадача встаёт в конец блока родителя с отступом в два пробела.
export function appendSubtask(note: { id: string; body: string }, taskId: string, raw: string): string {
  const task = tasksFromNote(note).find(t => t.id === taskId)
  const clean = raw.replace(/\s+/g, " ").trim()
  if (!task || !clean) return note.body
  const lines = note.body.split("\n")
  const indent = /^\s*/.exec(lines[task.line])?.[0] ?? ""
  const cr = lines[task.line].endsWith("\r") ? "\r" : ""
  lines.splice(blockEnd(lines, task.line), 0,
    `${indent}  - [ ] ${clean} ➕ ${localDay()}${cr}`)
  return lines.join("\n")
}
