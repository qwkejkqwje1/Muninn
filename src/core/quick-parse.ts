// Быстрый ввод: одна строка → заметка или задача со сроком.
//
//   Купить молоко завтра @Дом !!      → задача, срок завтра, папка «Дом»
//   Отчёт в пятницу #работа           → срок в ближайшую пятницу
//   Позвонить через 3 дня             → срок +3 дня
//   Сдать до 25.12 / 2026-12-25       → явная дата
//
// Формат задачи совместим с плагином Obsidian Tasks:
//   - [ ] текст 📅 2026-12-25 ⏫

export type Priority = 0 | 1 | 2 | 3

export const PRIORITY_MARK: Record<Priority, string> = {
  0: "", 1: "🔼", 2: "⏫", 3: "🔺"
}

export interface QuickParsed {
  text: string
  folder?: string
  due?: string
  priority: Priority
}

export function formatDate(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0")
  const d = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${m}-${d}`
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate())
  d.setDate(d.getDate() + days)
  return d
}

const WEEKDAYS: [RegExp, number][] = [
  [/воскресень[ея]/i, 0],
  [/понедельник/i, 1],
  [/вторник/i, 2],
  [/сред[уа]/i, 3],
  [/четверг/i, 4],
  [/пятниц[уа]/i, 5],
  [/суббот[уа]/i, 6]
]

const WORD = "(?<![\\p{L}\\d])"
const END = "(?![\\p{L}\\d])"

function validDate(y: number, m: number, d: number): Date | null {
  const date = new Date(y, m - 1, d)
  return date.getFullYear() === y &&
    date.getMonth() === m - 1 && date.getDate() === d
    ? date : null
}

interface DateHit { date: Date; from: number; to: number }

function findDate(text: string, today: Date): DateHit | null {
  const tryRe = (re: RegExp, build: (m: RegExpExecArray) => Date | null) => {
    const m = re.exec(text)
    if (!m) return null
    const date = build(m)
    return date ? { date, from: m.index, to: m.index + m[0].length } : null
  }
  const pre = "(?:(?:на|до|в|во|к)\\s+)?"

  return (
    // 2026-12-25
    tryRe(new RegExp(`${WORD}${pre}(\\d{4})-(\\d{2})-(\\d{2})${END}`, "iu"),
      m => validDate(+m[1], +m[2], +m[3])) ??
    // 25.12 или 25.12.2026
    tryRe(new RegExp(`${WORD}${pre}(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{4}))?${END}`, "iu"), m => {
      const year = m[3] ? +m[3] : today.getFullYear()
      const date = validDate(year, +m[2], +m[1])
      if (!date) return null
      // Без года: если дата уже прошла, имеется в виду следующий год.
      if (!m[3] && date < new Date(today.getFullYear(), today.getMonth(), today.getDate())) {
        return validDate(year + 1, +m[2], +m[1])
      }
      return date
    }) ??
    // послезавтра / завтра / сегодня
    tryRe(new RegExp(`${WORD}${pre}(послезавтра|завтра|сегодня)${END}`, "iu"), m =>
      addDays(today, { послезавтра: 2, завтра: 1, сегодня: 0 }[m[1].toLowerCase() as "завтра"])) ??
    // через N дней/недель/месяцев
    tryRe(new RegExp(`${WORD}через\\s+(?:(\\d{1,3})\\s+)?(день|дня|дней|неделю|недели|недель|месяц|месяца|месяцев)${END}`, "iu"), m => {
      const n = m[1] ? +m[1] : 1
      const unit = m[2].toLowerCase()
      if (unit.startsWith("д")) return addDays(today, n)
      if (unit.startsWith("н")) return addDays(today, 7 * n)
      const d = new Date(today.getFullYear(), today.getMonth() + n, today.getDate())
      return d
    }) ??
    // на следующей неделе — понедельник следующей недели
    tryRe(new RegExp(`${WORD}(?:на\\s+)?следующей\\s+неделе${END}`, "iu"), () => {
      const ahead = ((1 - today.getDay() + 7) % 7) || 7
      return addDays(today, ahead)
    }) ??
    // в выходные — ближайшая суббота, сегодня, если уже выходные
    tryRe(new RegExp(`${WORD}(?:в\\s+|к\\s+)?выходны(?:е|м)${END}`, "iu"), () =>
      addDays(today, today.getDay() === 0 || today.getDay() === 6
        ? 0
        : 6 - today.getDay())) ??
    // в конце недели — ближайшая пятница, в конце месяца — его последний день
    tryRe(new RegExp(`${WORD}(?:в\\s+|к\\s+)?конц(?:е|у)\\s+(недели|месяца)${END}`, "iu"), m => {
      if (m[1].toLowerCase() === "недели") {
        const ahead = (5 - today.getDay() + 7) % 7
        return addDays(today, ahead)
      }
      const end = new Date(today.getFullYear(), today.getMonth() + 1, 0)
      return end >= today
        ? end
        : new Date(today.getFullYear(), today.getMonth() + 2, 0)
    }) ??
    // день недели: ближайший строго после сегодняшнего
    (() => {
      for (const [re, day] of WEEKDAYS) {
        const hit = tryRe(
          new RegExp(`${WORD}${pre}(${re.source})${END}`, "iu"),
          () => {
            const ahead = ((day - today.getDay() + 7) % 7) || 7
            return addDays(today, ahead)
          })
        if (hit) return hit
      }
      return null
    })()
  )
}

function cut(text: string, from: number, to: number): string {
  return (text.slice(0, from) + " " + text.slice(to))
}

export function parseQuick(
  input: string, now: Date = new Date()
): QuickParsed {
  let text = input
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  // @Папка или @"Папка с пробелами"
  let folder: string | undefined
  const folderHit = /(?<![\p{L}\d])@(?:"([^"\n]+)"|([^\s#@"]+))/u.exec(text)
  if (folderHit) {
    folder = (folderHit[1] ?? folderHit[2]).replace(/^\/+|\/+$/g, "")
    text = cut(text, folderHit.index, folderHit.index + folderHit[0].length)
  }

  // !, !!, !!! — приоритет
  let priority: Priority = 0
  const prio = /(?:^|\s)(!{1,3})(?=\s|$)/.exec(text)
  if (prio) {
    priority = prio[1].length as Priority
    text = cut(text, prio.index, prio.index + prio[0].length)
  }

  const hit = findDate(text, today)
  const due = hit ? formatDate(hit.date) : undefined
  if (hit) text = cut(text, hit.from, hit.to)

  text = text.replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+|[ \t]+$/gm, "").trim()

  return { text, folder: folder || undefined, due, priority }
}

export type CaptureKind = "note" | "task" | "checklist"

export interface Capture {
  body: string
  title: string
  folder?: string
}

function taskLine(p: QuickParsed): string {
  return "- [ ] " + [
    p.text,
    PRIORITY_MARK[p.priority],
    p.due ? "📅 " + p.due : ""
  ].filter(Boolean).join(" ")
}

// Собирает заготовку заметки по режиму создания.
export function buildCapture(
  kind: CaptureKind, raw: string, now: Date = new Date(),
  // В обычной заметке «@имя» может быть упоминанием человека, поэтому
  // как папка она читается только если такая папка уже есть.
  knownFolders?: string[]
): Capture | null {
  if (!raw.trim()) return null

  if (kind === "note") {
    const parsed = parseQuick(raw, now)
    if (knownFolders) {
      const canonical = knownFolders.find(
        f => f.toLowerCase() === parsed.folder?.toLowerCase())
      if (!canonical) return { body: raw.trim(), title: "" }
      parsed.folder = canonical
    }
    // Даты и приоритет в обычной заметке — просто текст: разбор
    // применяется только к папке.
    const folderOnly = raw
      .replace(/(?<![\p{L}\d])@(?:"[^"\n]+"|[^\s#@"]+)/u, "")
      .replace(/[ \t]+$/gm, "")
      .trim()
    return { body: folderOnly, title: "", folder: parsed.folder }
  }

  if (kind === "task") {
    const parsed = parseQuick(raw.replace(/\n+/g, " "), now)
    if (!parsed.text) return null
    return {
      body: taskLine(parsed),
      title: parsed.text.slice(0, 100),
      folder: parsed.folder
    }
  }

  // checklist: каждая непустая строка — отдельный пункт
  let folder: string | undefined
  const lines = raw.split("\n").map(l => l.trim()).filter(Boolean)
    .map(line => {
      const parsed = parseQuick(line.replace(/^(?:[-*+]\s*)?(?:\[[ xX]\]\s*)?/, ""), now)
      folder ??= parsed.folder
      return parsed.text ? taskLine(parsed) : ""
    }).filter(Boolean)
  if (!lines.length) return null
  return { body: lines.join("\n"), title: "", folder }
}
