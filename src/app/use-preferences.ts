import { useState, useEffect } from "react"
import type { StartPage } from "../core/models"
import { readStartPage, themes } from "./pages"

// Настройки, которые хранятся только на этом устройстве.
export function usePreferences() {
  const [start, setStart] = useState<StartPage>(readStartPage)

  const [theme, setTheme] = useState(() => {
    const t = localStorage.getItem("muninn.theme")
    // Graphite заменён тёплой тёмной темой 0.6.2
    if (t === "graphite") return "ember"
    return t && themes.includes(t) ? t : "ember"
  })

  const [minutes, setMinutes] = useState(() => {
    const value = Number(
      localStorage.getItem("muninn.lock") ?? 15
    )

    return [1, 5, 15, 30, 60].includes(value)
      ? value
      : 15
  })

  // Настройки редактора и базы знаний (0.4.0), локально на
  // устройстве: номера строк, размер шрифта, формат даты
  // дневника, видимость шаблонов в поиске и графе.
  const [editorNumbers, setEditorNumbers] = useState(
    () => localStorage.getItem("muninn.editorNumbers") === "1"
  )
  const [editorFont, setEditorFont] = useState(() => {
    const value = Number(
      localStorage.getItem("muninn.editorFont") ?? 15
    )
    return [13, 15, 17, 19].includes(value) ? value : 15
  })
  const [dailyFormat, setDailyFormat] = useState(() => {
    const value = localStorage.getItem("muninn.dailyFormat")
    return value && ["YYYY-MM-DD", "DD.MM.YYYY", "DD-MM-YYYY"]
      .includes(value)
      ? value
      : "YYYY-MM-DD"
  })
  const [showTemplates, setShowTemplates] = useState(
    () => localStorage.getItem("muninn.showTemplates") === "1"
  )

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem("muninn.theme", theme)
  }, [theme])

  return {
    start,
    setStart,
    theme,
    setTheme,
    minutes,
    setMinutes,
    editorNumbers,
    setEditorNumbers,
    editorFont,
    setEditorFont,
    dailyFormat,
    setDailyFormat,
    showTemplates,
    setShowTemplates
  }
}
