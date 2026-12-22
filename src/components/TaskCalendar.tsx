import { useState } from "react"
import type { Task } from "../core/tasks"

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

export function TaskCalendar({ tasks, onOpen }: {
  tasks: Task[]
  onOpen: (noteId: string) => void
}) {
  const today = iso(new Date())
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [day, setDay] = useState(today)
  const byDay = new Map<string, Task[]>()
  for (const task of tasks) {
    if (task.due) byDay.set(task.due, [...(byDay.get(task.due) ?? []), task])
  }
  const lead = (month.getDay() + 6) % 7
  const length = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const shift = (n: number) =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <section className="calendar" aria-label="Календарь задач">
      <header>
        <button onClick={() => shift(-1)} aria-label="Предыдущий месяц">‹</button>
        <strong>{month.toLocaleDateString("ru", { month: "long", year: "numeric" })}</strong>
        <button onClick={() => shift(1)} aria-label="Следующий месяц">›</button>
      </header>
      <div className="calendar-grid">
        {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(n => <small key={n}>{n}</small>)}
        {Array.from({ length: lead }, (_, i) => <span key={"e" + i} />)}
        {Array.from({ length }, (_, i) => {
          const date = iso(new Date(month.getFullYear(), month.getMonth(), i + 1))
          const count = byDay.get(date)?.length ?? 0
          return (
            <button
              key={date}
              className={[date === day && "is-picked", date === today && "is-today",
                count && date < today && "is-late"].filter(Boolean).join(" ")}
              onClick={() => setDay(date)}
            >
              {i + 1}
              {count > 0 && <em>{count}</em>}
            </button>
          )
        })}
      </div>
      <ul>
        {(byDay.get(day) ?? []).map(task => (
          <li key={task.id}>
            <button onClick={() => onOpen(task.noteId)}>{task.title}</button>
          </li>
        ))}
        {!byDay.has(day) && <li>На этот день задач нет.</li>}
      </ul>
    </section>
  )
}
