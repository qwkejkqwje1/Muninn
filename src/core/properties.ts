// Свойства заметки (0.8) — YAML-frontmatter в начале тела, как в
// Obsidian: ---\nстатус: готово\n---. Формат хранилища не меняется:
// свойство — просто строки тела, слияние тела по строкам их сохраняет,
// старый клиент видит обычный Markdown. Подмножество YAML: скаляры,
// списки [a, b] и блочные списки «- пункт»; вложенные объекты не
// разбираем и при правке чужих ключей не трогаем.

export type PropertyValue = string | string[]
export interface NoteProperties {
  values: Record<string, PropertyValue>
  /** Тело без frontmatter. */
  rest: string
  hasFrontmatter: boolean
}

const KEY = /^([^\s:#][^:]*?):[ \t]*(.*)$/

function unquote(raw: string): string {
  const v = raw.trim()
  if (v.length >= 2 &&
    ((v.startsWith('"') && v.endsWith('"')) ||
     (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1)
  }
  return v
}

export function parseProperties(body: string): NoteProperties {
  const lines = body.split("\n")
  if (lines[0]?.trim() !== "---") {
    return { values: {}, rest: body, hasFrontmatter: false }
  }
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---")
  if (end < 0) return { values: {}, rest: body, hasFrontmatter: false }

  const values: Record<string, PropertyValue> = {}
  let listKey: string | null = null
  for (const line of lines.slice(1, end)) {
    const item = /^\s+-\s+(.*)$/.exec(line)
    if (item && listKey) {
      const current = values[listKey]
      if (Array.isArray(current)) current.push(unquote(item[1]))
      continue
    }
    const m = KEY.exec(line)
    if (!m) { listKey = null; continue }
    const key = m[1].trim()
    const raw = m[2].trim()
    if (raw.startsWith("[") && raw.endsWith("]")) {
      values[key] = raw.slice(1, -1).split(",")
        .map(unquote).filter(Boolean)
      listKey = null
    } else if (raw === "") {
      values[key] = []
      listKey = key
    } else {
      values[key] = unquote(raw)
      listKey = null
    }
  }
  // Пустой блочный список без пунктов — пустая строка, а не список.
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value) && !value.length) values[key] = ""
  }
  return {
    values,
    rest: lines.slice(end + 1).join("\n").replace(/^\n+/, ""),
    hasFrontmatter: true
  }
}

function quote(value: string): string {
  return /[:#[\]{}>|*&!%@`]/.test(value) || value !== value.trim()
    ? JSON.stringify(value)
    : value
}

export function serializeProperties(
  values: Record<string, PropertyValue>,
  rest: string
): string {
  const entries = Object.entries(values)
    .filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length))
  if (!entries.length) return rest
  const lines = entries.map(([key, value]) =>
    Array.isArray(value)
      ? `${key}: [${value.map(quote).join(", ")}]`
      : `${key}: ${quote(value)}`)
  return "---\n" + lines.join("\n") + "\n---\n\n" + rest
}

/** Поставить/убрать одно свойство, не трогая остальное тело. */
export function setProperty(
  body: string, key: string, value: PropertyValue | null
): string {
  const parsed = parseProperties(body)
  const values = { ...parsed.values }
  if (value === null || value === "") delete values[key]
  else values[key] = value
  return serializeProperties(values, parsed.rest)
}

export function propertyText(value: PropertyValue | undefined): string {
  if (value === undefined) return ""
  return Array.isArray(value) ? value.join(", ") : value
}

/** Колонки таблицы: самые частые ключи свойств по выборке. */
export function propertyColumns(
  bodies: readonly string[], max = 6
): string[] {
  const counts = new Map<string, number>()
  for (const body of bodies) {
    for (const key of Object.keys(parseProperties(body).values)) {
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ru"))
    .slice(0, max)
    .map(([key]) => key)
}
