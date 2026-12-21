import { add, attempt, draft, obj, read, report, resolve, str, time, type Files } from "./types"
import type { Note } from "../models"
const colors: Record<string, Note["color"]> = {
  DEFAULT: "default",
  RED: "rose",
  ORANGE: "amber",
  YELLOW: "amber",
  GREEN: "green",
  TEAL: "green",
  BLUE: "blue",
  PURPLE: "violet",
  PINK: "rose",
  BROWN: "amber",
  GRAY: "default",
  CERULEAN: "blue",
}
export function keep(files: Files) {
  const r = report()
  for (const [name, data] of files) {
    if (!/\.json$/i.test(name)) {
      if (!/\.(png|jpe?g|webp|gif)$/i.test(name)) r.skipped.push(`${name}: не JSON Keep`)
      continue
    }
    attempt(r, name, () => {
      const x: unknown = JSON.parse(read(data))
      if (
        !obj(x) ||
        (![x.title, x.textContent].some((v) => typeof v === "string") &&
          !Array.isArray(x.listContent) &&
          !Array.isArray(x.attachments))
      )
        throw Error("формат Keep не распознан")
      const n = draft("Импорт/Keep"),
        warnings: string[] = [],
        paths: string[] = []
      n.title = str(x.title)
      n.body = str(x.textContent)
      for (const key of ["labels", "attachments", "listContent"])
        if (x[key] != null && !Array.isArray(x[key])) warnings.push(`${key}: ожидался массив`)
      if (Array.isArray(x.listContent))
        x.listContent.forEach((it, i) => {
          if (obj(it) && typeof it.text === "string") {
            const clean = it.text.replace(/\r?\n+/g, " ").trim()
            if (clean) {
              n.body += (n.body ? "\n" : "") + `- [${it.isChecked === true ? "x" : " "}] ${clean}`
            }
          } else warnings.push(`Пункт ${i + 1}: нет текста`)
        })
      if (Array.isArray(x.labels))
        x.labels.forEach((l, i) => {
          if (obj(l) && str(l.name)) n.tags.push(str(l.name))
          else warnings.push(`Метка ${i + 1}: нет имени`)
        })
      n.color = colors[str(x.color)] ?? "default"
      n.pinned = x.isPinned === true
      n.deleted = x.isTrashed === true
      n.archived = x.isArchived === true
      const usec = (v: unknown) => {
        if (v == null) return undefined
        const ms = time(Math.floor(Number(v) / 1000))
        return ms && ms > 0 ? ms : undefined
      }
      const created = usec(x.createdTimestampUsec)
      const updated = usec(x.editedTimestampUsec)
      n.created = created ?? updated
      n.updated = updated ?? created
      if (Array.isArray(x.attachments))
        x.attachments.forEach((a, i) => {
          if (
            !obj(a) ||
            !str(a.filePath) ||
            (str(a.mimetype) && !str(a.mimetype).startsWith("image/"))
          ) {
            warnings.push(`Вложение ${i + 1}: отсутствует путь или не изображение`)
            return
          }
          const p = resolve(files, name, str(a.filePath), warnings)
          if (p) paths.push(p)
        })
      if (!n.title && !n.body && !paths.length) throw Error(["пустая заметка", ...warnings].join("; "))
      add(r, name, n, paths, warnings)
    })
  }
  return r
}
