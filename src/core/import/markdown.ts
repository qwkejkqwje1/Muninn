import { add, attempt, draft, read, report, resolve, time, type Files } from "./types"
import { noteSchema } from "../models"
function scalar(s: string): string {
  const v = s.trim()
  if (v.startsWith('"')) return JSON.parse(v)
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  return v
}
export function markdown(files: Files) {
  const r = report()
  for (const [name, bytes] of files) {
    if (/(^|\/)\.(obsidian|muninn)\//i.test(name)) {
      r.skipped.push(`${name}: служебный файл`)
      continue
    }
    if (!/\.md$/i.test(name)) {
      if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) r.skipped.push(`${name}: не Markdown`)
      continue
    }
    attempt(r, name, () => {
      const raw = read(bytes),
        head = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(raw)
      if (/^---\r?\n/.test(raw) && !head) throw Error("незакрытый frontmatter")
      const meta = new Map<string, string>(),
        tags: string[] = [],
        warnings: string[] = [],
        paths: string[] = []
      let key = ""
      if (head?.index === 0)
        for (const line of head[1].split(/\r?\n/)) {
          const pair = /^([\w-]+):\s*(.*)/.exec(line)
          if (pair) {
            key = pair[1]
            const value = pair[2].trim()
            if (key === "tags") {
              if (value)
                tags.push(
                  ...(value.replace(/^\[|\]$/g, "").match(/"(?:\\.|[^"\\])*"|'[^']*'|[^,]+/g) ?? [])
                    .map(scalar)
                    .filter(Boolean),
                )
            } else if (/^(title|created|updated|folder|color|pinned|muninn_\w+)$/.test(key))
              meta.set(key, scalar(value))
          } else if (key === "tags" && /^\s*-\s+/.test(line))
            tags.push(scalar(line.replace(/^\s*-\s+/, "")))
          else if (line.trim() && !line.trim().startsWith("#")) warnings.push(`Не разобрано: ${line}`)
        }
      const parts = name.split("/"),
        file = parts.pop()!,
        n = draft(meta.get("muninn_folder") ?? meta.get("folder") ?? (parts.join("/") || "Входящие"))
      n.title = meta.get("title") ?? file.slice(0, -3)
      n.tags = tags
      n.created = time(meta.get("created"))
      n.updated = time(meta.get("updated"))
      const color = noteSchema.shape.color.safeParse(
        meta.get("muninn_color") ?? meta.get("color") ?? "default",
      )
      if (color.success) n.color = color.data
      else warnings.push("Неизвестный цвет")
      n.pinned = (meta.get("muninn_pinned") ?? meta.get("pinned")) === "true"
      n.archived = meta.get("muninn_archived") === "true"
      const id = meta.get("muninn_id"),
        valid = id && noteSchema.shape.id.safeParse(id).success
      if (id && !valid) warnings.push("Неверный muninn_id")
      const body = head?.index === 0 ? raw.slice(head[0].length) : raw
      n.body = body.replace(
        /!\[\[([^\]]+)\]\]|!\[[^\]]*\]\(([^)]+)\)/g,
        (full: string, wiki: string, url: string) => {
          const ref = (wiki || url).replace(/^<|>$/g, "")
          if (/^https?:/i.test(ref)) {
            warnings.push(`${ref}: внешние ссылки не загружаются`)
            return full
          }
          const p = resolve(files, name, ref, warnings)
          if (!p) return full
          if (paths.length >= 10) {
            warnings.push(`${ref}: лимит вложений`)
            return full
          }
          paths.push(p)
          return ""
        },
      )
      // Удаляем разделители экспорта, но сохраняем пробелы в блоках кода.
      if (valid) {
        n.body = n.body.replace(/^\r?\n/, "")
        if (paths.length) n.body = n.body.replace(/(?:\r?\n)+$/, "")
      }
      add(r, name, n, paths, warnings, valid ? id : undefined)
    })
  }
  return r
}
