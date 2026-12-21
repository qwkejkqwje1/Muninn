import { add, attempt, draft, obj, report, str, time } from "./types"
export function tasks(data: unknown) {
  const r = report()
  const lists = Array.isArray(data)
    ? data
    : obj(data)
      ? Array.isArray(data.tasks)
        ? [data]
        : data.items
      : null
  if (!Array.isArray(lists) || !lists.length) {
    r.skipped.push("Формат Google Tasks не распознан или нет списков")
    return r
  }
  lists.forEach((list, i) =>
    attempt(r, `Список ${i + 1}`, () => {
      if (!obj(list) || !str(list.title) || !Array.isArray(list.tasks ?? list.items))
        throw Error("нет названия или массива задач")
      const n = draft("Импорт/Tasks"),
        lines: string[] = []
      n.title = `Задачи: ${list.title}`
      n.updated = time(list.updated)
      const entries = (list.tasks ?? list.items) as unknown[]
      entries.forEach((t, j) =>
        attempt(r, `${n.title}, пункт ${j + 1}`, () => {
          if (!obj(t) || !str(t.title)) throw Error("нет текста задачи")
          let line = `- [${t.status === "completed" ? "x" : " "}] ${str(t.title).replace(/\r?\n+/g, " ").trim()}`
          if (t.due) {
            time(t.due)
            line += ` 📅 ${str(t.due).split("T")[0]}`
          }
          if (t.completed) {
            time(t.completed)
            line += ` (выполнено: ${str(t.completed).split("T")[0]})`
          }
          if (str(t.notes)) line += "\n  " + str(t.notes).replace(/\n/g, "\n  ")
          lines.push(line)
        }),
      )
      if (entries.length && !lines.length) throw Error("нет читаемых задач")
      n.body = lines.join("\n")
      add(r, n.title, n)
    }),
  )
  return r
}
