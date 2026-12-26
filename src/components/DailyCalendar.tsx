import { useMemo, useState } from "react"
import { ChevronLeft, ChevronRight, X } from "lucide-react"
import type { Note } from "../core/models"
import { DAILY_FOLDER, dailyName } from "../core/templates"

// Календарь заметок (0.8): дни с созданными заметками и заметками
// дневника. Клик по дню открывает/создаёт заметку дня этой даты.
export default function DailyCalendar({
  notes, dailyFormat, openDailyOn, close
}: {
  notes: Note[]
  dailyFormat?: string
  openDailyOn: (date: Date) => void
  close: () => void
}) {
  const today = new Date()
  const [cursor, setCursor] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), 1))

  const byDay = useMemo(() => {
    const map = new Map<string, { count: number; daily: boolean }>()
    const key = (d: Date) =>
      `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    for (const note of notes) {
      if (note.deleted) continue
      const created = key(new Date(note.created))
      const entry = map.get(created) ?? { count: 0, daily: false }
      entry.count++
      map.set(created, entry)
      if (note.folder.trim() === DAILY_FOLDER) {
        // Заметка дневника помечает свой день по заголовку-дате.
        for (let back = 0; back < 370; back++) {
          const d = new Date(today.getFullYear(), today.getMonth(),
            today.getDate() - back)
          if (dailyName(d, dailyFormat) === note.title.trim()) {
            const k = key(d)
            const e = map.get(k) ?? { count: 0, daily: false }
            e.daily = true
            map.set(k, e)
            break
          }
        }
      }
    }
    return map
    // today меняется раз в сутки — пересчёт по notes достаточен.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, dailyFormat])

  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const first = new Date(year, month, 1)
  const lead = (first.getDay() + 6) % 7
  const days = new Date(year, month + 1, 0).getDate()
  const cells: (Date | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, i) => new Date(year, month, i + 1))
  ]

  return (
    <div className="overlay" onClick={e => {
      if (e.target === e.currentTarget) close()
    }}>
      <section className="panel calendar-panel" role="dialog"
        aria-label="Календарь заметок">
        <header className="calendar-head">
          <button type="button" aria-label="Предыдущий месяц"
            onClick={() => setCursor(new Date(year, month - 1, 1))}>
            <ChevronLeft size={16} />
          </button>
          <strong>
            {cursor.toLocaleDateString("ru-RU",
              { month: "long", year: "numeric" })}
          </strong>
          <button type="button" aria-label="Следующий месяц"
            onClick={() => setCursor(new Date(year, month + 1, 1))}>
            <ChevronRight size={16} />
          </button>
          <span className="spacer" />
          <button type="button" aria-label="Закрыть" onClick={close}>
            <X size={16} />
          </button>
        </header>
        <div className="calendar-grid calendar-weekdays">
          {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map(d => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <div className="calendar-grid">
          {cells.map((date, i) => {
            if (!date) return <span key={i} />
            const info = byDay.get(
              `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`)
            const isToday = date.toDateString() === today.toDateString()
            return (
              <button
                key={i}
                type="button"
                className={"calendar-day" +
                  (isToday ? " is-today" : "") +
                  (info?.daily ? " has-daily" : "")}
                title={info
                  ? `Заметок создано: ${info.count}` +
                    (info.daily ? ", есть заметка дня" : "")
                  : "Заметка дня"}
                onClick={() => { close(); openDailyOn(date) }}
              >
                {date.getDate()}
                {info && <small>{info.count}</small>}
              </button>
            )
          })}
        </div>
        <p className="muted">
          Число — сколько заметок создано в этот день, точка — заметка
          дневника. Клик открывает заметку дня.
        </p>
      </section>
    </div>
  )
}
