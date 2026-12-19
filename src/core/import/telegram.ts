import { add, attempt, draft, obj, report, resolve, str, time, type Files, type Mode } from "./types"
function entity(v: unknown): string {
  if (typeof v === "string") return v
  if (!obj(v) || typeof v.text !== "string") throw Error("неверная сущность текста")
  const t = v.text
  switch (v.type) {
    case "text_link":
    case "link":
      return `[${t}](${str(v.href) || t})`
    case "bold":
      return `**${t}**`
    case "italic":
      return `*${t}*`
    case "code":
      return "`" + t + "`"
    case "pre":
      return "\n```\n" + t + "\n```\n"
    case "strikethrough":
      return `~~${t}~~`
    default:
      return t
  }
}
interface Message {
  id: string
  date: number
  day: string
  clock: string
  text: string
  paths: string[]
  warnings: string[]
}
export function telegram(data: unknown, files: Files, mode: Mode = "messages", origin = "result.json") {
  const r = report(),
    messages: Message[] = []
  if (!obj(data) || !Array.isArray(data.messages)) {
    r.skipped.push("Нет массива messages в экспорте Telegram")
    return r
  }
  data.messages.forEach((x, i) => {
    const id = obj(x) ? String(x.id ?? i + 1) : String(i + 1)
    attempt(r, `Сообщение ${id}`, () => {
      if (!obj(x) || x.type !== "message")
        throw Error(obj(x) && x.type === "service" ? "служебное сообщение" : "неизвестный тип")
      const raw = str(x.date),
        date = time(/T\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(raw) ? raw + "Z" : raw)
      if (date === undefined || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) throw Error("нет даты ISO")
      const warnings: string[] = [],
        paths: string[] = []
      let text = Array.isArray(x.text) ? x.text.map(entity).join("") : entity(x.text ?? "")
      for (const ref of new Set([str(x.photo), str(x.file)]))
        if (ref) {
          if (
            ref === x.file &&
            !/\.(png|jpe?g|webp|gif)$/i.test(ref) &&
            !str(x.mime_type).startsWith("image/")
          ) {
            warnings.push(`${ref}: не изображение`)
            text += `\nФайл: ${ref}`
            continue
          }
          const path = resolve(files, origin, ref, warnings)
          if (path) paths.push(path)
        }
      if (!text.trim() && !paths.length) throw Error(warnings.join("; ") || "нет текста и фото")
      if (x.forwarded_from) text = `> Переслано от ${x.forwarded_from}\n${text}`
      if (x.reply_to_message_id) text = `> Ответ на #${x.reply_to_message_id}\n${text}`
      messages.push({ date, day: raw.slice(0, 10), clock: raw.slice(11, 16), text, paths, warnings, id })
    })
  })
  const groups: Message[][] = []
  messages
    .sort((a, b) => a.date - b.date)
    .forEach((m, i) => {
      const prev = messages[i - 1]
      if (
        !prev ||
        mode === "messages" ||
        (mode === "days" && prev.day !== m.day) ||
        (mode === "smart" && m.date - prev.date > 600000)
      )
        groups.push([])
      groups[groups.length - 1].push(m)
    })
  for (const group of groups) {
    const first = group[0],
      title =
        mode === "feed"
          ? "Избранное Telegram"
          : mode === "days"
            ? `Telegram · ${first.day}`
            : `Telegram · ${first.day} ${first.clock} #${first.id}`
    let paths: string[] = [],
      lines: string[] = [],
      warnings: string[] = [],
      part = 0,
      start = first.date,
      last = start,
      length = 0
    function flush() {
      const n = draft("Импорт/Telegram")
      n.title = title + (part++ ? " (продолжение)" : "")
      n.tags = ["telegram"]
      n.created = start
      n.updated = last
      n.body = lines.join("\n\n")
      add(r, n.title, n, paths, warnings)
      paths = []
      lines = []
      warnings = []
      length = 0
    }
    for (const m of group) {
      const line =
        mode === "messages" ? m.text : `**${mode === "days" ? "" : m.day + " "}${m.clock}** ${m.text}`
      if (lines.length && (paths.length + m.paths.length > 10 || length + line.length > 1000000)) {
        flush()
        start = m.date
      }
      last = m.date
      lines.push(line)
      length += line.length + 2
      paths.push(...m.paths)
      warnings.push(...m.warnings.map((w) => `#${m.id}: ${w}`))
    }
    flush()
  }
  return r
}
