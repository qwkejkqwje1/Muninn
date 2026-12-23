import { useEffect, useRef, useState } from "react"
import type { Note } from "../core/models"

const local = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, "")

// Календарь телефона напомнит и при закрытом приложении. Текст заметки
// в файл не попадает, только название.
function downloadIcs(note: Note, at: number) {
  const title = (note.title || "Заметка Muninn").replace(/[\\;,]/g, "\\$&").replace(/\r?\n/g, " ")
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Muninn//RU", "BEGIN:VEVENT",
    "UID:" + note.id + "@muninn", "DTSTAMP:" + stamp(Date.now()), "DTSTART:" + stamp(at),
    "SUMMARY:" + title, "BEGIN:VALARM", "TRIGGER:PT0M", "ACTION:DISPLAY",
    "DESCRIPTION:" + title, "END:VALARM", "END:VEVENT", "END:VCALENDAR"].join("\r\n")
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar" }))
  Object.assign(document.createElement("a"), { href: url, download: "reminder.ics" }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ReminderField({ note, onChange }: {
  note: Note
  onChange: (remindAt: number | undefined) => void
}) {
  const [open, setOpen] = useState(false)
  if (!open && !note.remindAt) {
    return (
      <button type="button" className="editor-prop reminder-add"
        onClick={() => setOpen(true)}>
        ⏰ Напомнить
      </button>
    )
  }
  return (
    <span className="editor-prop">
      ⏰
      <input
        type="datetime-local"
        aria-label="Напомнить"
        value={note.remindAt ? local(note.remindAt) : ""}
        onChange={e => {
          const at = e.target.value ? new Date(e.target.value).getTime() : undefined
          if (at && typeof Notification !== "undefined" && Notification.permission === "default") {
            void Notification.requestPermission()
          }
          onChange(at)
        }}
      />
      {note.remindAt && (
        <button type="button" onClick={() => downloadIcs(note, note.remindAt!)}>
          В календарь
        </button>
      )}
    </span>
  )
}

// Напоминания, пока приложение открыто (хотя бы в фоне).
export function useReminders(notes: Note[], notify: (note: Note) => void) {
  const latest = useRef({ notes, notify })
  latest.current = { notes, notify }
  useEffect(() => {
    const check = () => {
      for (const note of latest.current.notes) {
        const at = note.remindAt
        if (!at || note.deleted || at > Date.now() || Date.now() - at > 7 * 86400000) continue
        const key = `muninn.reminded.${note.id}.${at}`
        if (localStorage.getItem(key)) continue
        localStorage.setItem(key, "1")
        latest.current.notify(note)
        if (typeof Notification !== "undefined" && Notification.permission === "granted") {
          void navigator.serviceWorker?.ready.then(sw =>
            sw.showNotification(note.title || "Напоминание Muninn", { tag: key }))
        }
      }
    }
    const first = setTimeout(check, 3000)
    const timer = setInterval(check, 30000)
    return () => { clearTimeout(first); clearInterval(timer) }
  }, [])
}
