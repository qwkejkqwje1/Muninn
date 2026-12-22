import { useEffect, useState } from "react"
import type { Note } from "../core/models"

// Всплывающая карточка заметки при наведении на wiki-ссылку.
export function WikiHover({ notes }: { notes: Note[] }) {
  const [hover, setHover] = useState<{ note: Note; x: number; y: number } | null>(null)
  useEffect(() => {
    const over = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.("[data-wiki-title], .muninn-wiki")
      if (!link) return setHover(null)
      const title = (link.getAttribute("data-wiki-title") ?? link.textContent ?? "")
        .trim().toLowerCase()
      const note = notes.filter(n => !n.deleted && n.title.trim().toLowerCase() === title)
        .sort((a, b) => b.updated - a.updated)[0]
      const box = link.getBoundingClientRect()
      setHover(note ? {
        note,
        x: Math.max(8, Math.min(box.left, window.innerWidth - 340)),
        y: Math.min(box.bottom + 6, window.innerHeight - 220)
      } : null)
    }
    document.addEventListener("mouseover", over)
    return () => document.removeEventListener("mouseover", over)
  }, [notes])

  if (!hover) return null
  return (
    <aside className="wiki-hover" style={{ left: hover.x, top: hover.y }}>
      <strong>{hover.note.title}</strong>
      <p>{hover.note.body.slice(0, 400) || "Пустая заметка"}</p>
    </aside>
  )
}
