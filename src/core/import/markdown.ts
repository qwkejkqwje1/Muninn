import {
  add, attempt, draft, read, report, resolve, time,
  MAX_FILE_BYTES, type Files
} from "./types"
import { noteSchema } from "../models"
function scalar(s: string): string {
  const v = s.trim()
  if (v.startsWith('"')) return JSON.parse(v)
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'")
  return v
}
export function markdown(files: Files) {
  const r = report()
  // Вложения, на которые сослалась хоть одна заметка: их не
  // показываем в «пропущено» вторым проходом ниже.
  const referenced = new Set<string>()
  for (const [name, bytes] of files) {
    if (/(^|\/)\.(obsidian|muninn)\//i.test(name)) {
      r.skipped.push(`${name}: служебный файл`)
      continue
    }
    if (!/\.md$/i.test(name)) continue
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
            } else if (/^(title|created|updated|folder|color|pinned|remindAt|remind_at|muninn_\w+)$/.test(key))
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
      const remind =
        meta.get("muninn_remind_at") ?? meta.get("remindAt") ??
        meta.get("remind_at")
      if (remind) {
        try {
          const at = time(remind)
          if (at) n.remindAt = at
          else warnings.push("Неверная дата напоминания")
        } catch {
          warnings.push("Неверная дата напоминания")
        }
      }
      const id = meta.get("muninn_id"),
        valid = id && noteSchema.shape.id.safeParse(id).success
      if (id && !valid) warnings.push("Неверный muninn_id")
      const filePaths: string[] = []
      const body = head?.index === 0 ? raw.slice(head[0].length) : raw
      // Встраивания ![[…]]/![…](…) и файловые ссылки [[Attachments/…]]:
      // картинки — в images, прочие файлы — в note.files. Ссылка на
      // заметку ([[Название]] без расширения или .md) остаётся текстом.
      n.body = body.replace(
        /(!?)\[\[([^\]]+)\]\]|!\[([^\]]*)\]\(([^)]+)\)/g,
        (full: string, bang: string, wiki: string,
         _alt: string, url: string) => {
          const embed = bang === "!" || url !== undefined
          const ref = (wiki || url).replace(/^<|>$/g, "")
          if (/^https?:/i.test(ref)) {
            if (embed) {
              warnings.push(`${ref}: внешние ссылки не загружаются`)
            }
            return full
          }
          const target = ref.split("|")[0].split("#")[0]
          const ext = /\.([a-z0-9]+)$/i.exec(target)?.[1].toLowerCase()
          if (!embed && (!ext || ext === "md")) return full
          const p = resolve(files, name, ref, warnings)
          if (!p || /\.md$/i.test(p)) return full
          referenced.add(p)
          if (/\.(png|jpe?g|gif|webp)$/i.test(p)) {
            if (paths.length >= 10) {
              warnings.push(`${ref}: лимит вложений`)
              return full
            }
            paths.push(p)
            return ""
          }
          if (filePaths.includes(p)) return ""
          if (filePaths.length >= 10) {
            warnings.push(`${ref}: лимит файловых вложений`)
            return full
          }
          if ((files.get(p)?.byteLength ?? 0) > MAX_FILE_BYTES) {
            warnings.push(`${ref}: файл больше 10 МиБ, не импортирован`)
            return full
          }
          filePaths.push(p)
          return ""
        },
      )
      // Удаляем разделители экспорта, но сохраняем пробелы в блоках кода.
      if (valid) {
        n.body = n.body.replace(/^\r?\n/, "")
        if (paths.length || filePaths.length) {
          n.body = n.body.replace(/(?:\r?\n)+$/, "")
        }
      }
      add(r, name, n, paths, warnings, valid ? id : undefined, filePaths)
    })
  }
  // Файлы архива, не связанные ни с одной заметкой, не теряем
  // молча. Несвязанные картинки по-прежнему пропускаем тихо:
  // в чужих хранилищах их бывает много.
  for (const name of files.keys()) {
    if (/\.md$/i.test(name)) continue
    if (/(^|\/)\.(obsidian|muninn)\//i.test(name)) continue
    if (referenced.has(name)) continue
    if (/\.(png|jpe?g|gif|webp)$/i.test(name)) continue
    r.skipped.push(`${name}: вложение не связано ни с одной заметкой`)
  }
  return r
}
