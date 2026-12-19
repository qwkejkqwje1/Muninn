// Быстрый ввод: #тег, @Папка/Вложенная, даты словами
// (сегодня/завтра/послезавтра/через N дней/в пятницу/25.12),
// приоритет !!!/!!/!. Задача собирается в формате Obsidian Tasks.

export interface QuickParsed {
  text: string
  tags: string[]
  folder?: string
  due?: string
  priority: 0 | 1 | 2 | 3
}

const WEEKDAYS: Record<string, number> = {
  "воскресенье": 0, "понедельник": 1, "вторник": 2, "среду": 3,
  "среда": 3, "четверг": 4, "пятницу": 5, "пятница": 5, "субботу": 6,
  "суббота": 6
}

function iso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate())
}

function addDays(base: Date, days: number): Date {
  const d = new Date(base)
  d.setDate(d.getDate() + days)
  return d
}

export function parseQuick(input: string, now = new Date()): QuickParsed {
  let text = " " + input.trim() + " "
  const tags: string[] = []
  let folder: string | undefined
  let due: string | undefined
  let priority: QuickParsed["priority"] = 0

  text = text.replace(/\s#([\p{L}\p{N}_/-]+)/gu, (_, tag) => {
    tags.push(tag.toLowerCase())
    return " "
  })
  text = text.replace(/\s@"([^"]+)"/, (_, f) => { folder = f; return " " })
  text = text.replace(/\s@([\p{L}\p{N}_/-]+)/u, (_, f) => {
    folder = f
    return " "
  })

  const prio = text.match(/\s(!{1,3})(?=\s|$)/)
  if (prio) {
    priority = prio[1].length as QuickParsed["priority"]
    text = text.replace(prio[0], " ")
  }

  const lower = text.toLowerCase()
  const take = (re: RegExp, make: (m: RegExpMatchArray) => string | undefined) => {
    if (due) return
    const m = lower.match(re)
    if (!m) return
    const value = make(m)
    if (!value) return
    due = value
    text = text.slice(0, m.index) + " " + text.slice(m.index! + m[0].length)
  }

  take(/(?<![\p{L}])послезавтра(?![\p{L}])/u, () => iso(addDays(now, 2)))
  take(/(?<![\p{L}])завтра(?![\p{L}])/u, () => iso(addDays(now, 1)))
  take(/(?<![\p{L}])сегодня(?![\p{L}])/u, () => iso(now))
  take(/(?<![\p{L}])через\s+(\d+)\s+(?:дней|дня|день)(?![\p{L}])/u,
    m => iso(addDays(now, Number(m[1]))))
  take(/(?<![\p{L}])через\s+неделю(?![\p{L}])/u, () => iso(addDays(now, 7)))
  take(/(?<![\p{L}])через\s+(\d+)\s+недел[юиь](?![\p{L}])/u,
    m => iso(addDays(now, Number(m[1]) * 7)))
  take(/(?<![\p{L}])через\s+месяц(?![\p{L}])/u, () => {
    const d = new Date(now); d.setMonth(d.getMonth() + 1); return iso(d)
  })
  take(/(?<![\p{L}])в\s+(воскресенье|понедельник|вторник|среду|четверг|пятницу|субботу)(?![\p{L}])/u,
    m => {
      const target = WEEKDAYS[m[1]]
      let delta = (target - now.getDay() + 7) % 7
      if (delta === 0) delta = 7
      return iso(addDays(now, delta))
    })
  take(/\b(?:до\s+)?(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\b/, m => {
    const day = Number(m[1]), month = Number(m[2])
    let year = m[3] ? Number(m[3]) : now.getFullYear()
    const d = new Date(year, month - 1, day)
    if (d.getDate() !== day || d.getMonth() !== month - 1)
      return undefined
    if (!m[3] && iso(d) < iso(now)) {
      year += 1
      return iso(new Date(year, month - 1, day))
    }
    return iso(d)
  })
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/, m => m[0])

  return {
    text: text.replace(/[ \t]+/g, " ").replace(/ \n/g, "\n").trim(),
    tags, folder, due, priority
  }
}

const PRIO_ICON = ["", "🔽", "🔼", "⏫"]

export interface Capture {
  title: string
  body: string
  folder?: string
  tags: string[]
}

export function buildCapture(
  mode: "note" | "task" | "checklist",
  input: string,
  now = new Date()
): Capture | null {
  if (mode === "checklist") {
    const lines = input.split("\n").map(l => l.trim()).filter(Boolean)
    if (!lines.length) return null
    const items: string[] = []
    let folder: string | undefined
    const tags: string[] = []
    for (const line of lines) {
      const clean = line.replace(/^(-\s*)?\[\s?\]\s*/, "")
      const p = parseQuick(clean, now)
      if (!p.text) continue
      folder = folder ?? p.folder
      tags.push(...p.tags)
      items.push("- [ ] " + p.text +
        (p.priority ? " " + PRIO_ICON[p.priority] : "") +
        (p.due ? " 📅 " + p.due : ""))
    }
    if (!items.length) return null
    return {
      title: items[0].replace("- [ ] ", "").slice(0, 100),
      body: items.join("\n"), folder, tags: [...new Set(tags)]
    }
  }

  const p = parseQuick(input, now)
  if (!p.text) return null
  if (mode === "task") {
    return {
      title: p.text.slice(0, 100),
      body: "- [ ] " + p.text +
        (p.priority ? " " + PRIO_ICON[p.priority] : "") +
        (p.due ? " 📅 " + p.due : ""),
      folder: p.folder, tags: p.tags
    }
  }
  return {
    title: p.text.split("\n")[0].slice(0, 100),
    body: p.text, folder: p.folder, tags: p.tags
  }
}
