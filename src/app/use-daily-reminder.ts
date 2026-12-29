import { useEffect, useRef } from "react"

// Флаг ставится в момент показа, а не во время планирования. Отмена
// эффекта (включая React StrictMode) не теряет напоминание за день.
export function useDailyReminder(day: string, text: string | null,
  show: (toast: { text: string }) => void) {
  const shown = useRef("")
  useEffect(() => {
    if (!text || shown.current === day) return
    const key = "muninn.taskReminder.last"
    const timer = window.setTimeout(() => {
      try {
        if (localStorage.getItem(key) === day || localStorage.getItem("muninn.taskReminder." + day)) return
      } catch { /* без доступа к хранилищу достаточно отметки сессии */ }
      show({ text })
      shown.current = day
      try { localStorage.setItem(key, day) } catch { /* отметка в памяти */ }
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [day, text, show])
}
