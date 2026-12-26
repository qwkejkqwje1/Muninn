import { useEffect, useMemo, useRef, useState } from "react"
import {
  Search,
  FileText,
  Command,
  Clock,
  X
} from "lucide-react"
import { noteTitle, type Note } from "../core/models"
import { formatNoteDateTime } from "../core/note-display"
import { matchesSearch, parseSearch, snippetParts, type SnippetPart } from "../core/search"

export interface PaletteCommand {
  id: string
  label: string
  hint?: string
  run: () => void
}

interface CommandPaletteProps {
  notes: Note[]
  recentIds?: string[]
  commands: PaletteCommand[]
  onOpenNote: (note: Note) => void
  onClose: () => void
}

interface PaletteItem {
  key: string
  kind: "command" | "note"
  title: string
  sub?: string
  snippet?: SnippetPart[]
  run: () => void
}

export default function CommandPalette({
  notes,
  recentIds = [],
  commands,
  onOpenNote,
  onClose
}: CommandPaletteProps) {
  const [text, setText] = useState("")
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const items = useMemo<PaletteItem[]>(() => {
    const q = text.trim().toLowerCase()
    const tokens = q ? q.split(/\s+/).filter(Boolean) : []
    const matches = (haystack: string) =>
      tokens.every(t => haystack.includes(t))

    const cmdItems: PaletteItem[] = commands
      .filter(c => !tokens.length || matches((c.label + " " + (c.hint ?? "")).toLowerCase()))
      .map(c => ({
        key: "cmd:" + c.id,
        kind: "command",
        title: c.label,
        sub: c.hint,
        run: () => {
          onClose()
          c.run()
        }
      }))

    const query = parseSearch(text)
    // Команды не отвечают на фильтры «#тег» и «в:папка».
    const filtered = query.tags.length > 0 || query.folders.length > 0 ||
      query.hasLink || query.hasImage || query.hasTask || query.isInbox ||
      Boolean(query.color)

    const noteItems: PaletteItem[] = []
    for (const n of notes) {
      const title = noteTitle(n)
      if (tokens.length && !matchesSearch(n, query)) continue
      noteItems.push({
        key: "note:" + n.id,
        kind: "note",
        title,
        snippet: snippetParts(n, query),
        sub: `${n.folder || "Входящие"} · ${formatNoteDateTime(n.created)}`,
        run: () => {
          onClose()
          onOpenNote(n)
        }
      })
      if (noteItems.length >= 25) break
    }

    // Если запрос пустой: сначала недавние заметки, затем топ-команды и остальные заметки.
    if (!tokens.length) {
      const byId = new Map(notes.map(n => [n.id, n]))
      const recentSet = new Set<string>()
      const recentItems: PaletteItem[] = []
      for (const id of recentIds) {
        const n = byId.get(id)
        if (!n || recentSet.has(id)) continue
        recentSet.add(id)
        recentItems.push({
          key: "recent:" + n.id,
          kind: "note",
          title: noteTitle(n),
          sub: `Недавняя · ${formatNoteDateTime(n.created)}`,
          run: () => {
            onClose()
            onOpenNote(n)
          }
        })
        if (recentItems.length >= 5) break
      }
      const restNotes = noteItems.filter(i => !recentSet.has(i.key.slice(5)))
      return [...recentItems, ...cmdItems.slice(0, 6), ...restNotes.slice(0, 10)]
    }

    return [...noteItems, ...(filtered ? [] : cmdItems)].slice(0, 30)
  }, [text, commands, notes, recentIds, onClose, onOpenNote])

  useEffect(() => {
    setIndex(0)
  }, [text])

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault()
      onClose()
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      setIndex(i => (items.length ? (i + 1) % items.length : 0))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setIndex(i => (items.length ? (i - 1 + items.length) % items.length : 0))
    } else if (e.key === "Enter" && items[index]) {
      e.preventDefault()
      items[index].run()
    }
  }

  return (
    <div
      className="overlay palette-overlay"
      onClick={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <section
        className="palette"
        role="dialog"
        aria-label="Командная палитра"
        onKeyDown={onKeyDown}
      >
        <div className="palette-input-row">
          <Search size={17} />
          <input
            ref={inputRef}
            value={text}
            spellCheck={false}
            autoComplete="off"
            placeholder="Текст, #тег, в:папка, has:task или команда"
            onChange={e => setText(e.target.value)}
          />
          <button type="button" onClick={onClose} aria-label="Закрыть">
            <X size={16} />
          </button>
        </div>

        <div className="palette-list" role="listbox">
          {items.map((item, i) => (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={i === index}
              className={"palette-item" + (i === index ? " active" : "")}
              onMouseEnter={() => setIndex(i)}
              onClick={item.run}
            >
              {item.kind === "command"
                ? <Command size={15} className="accent" />
                : <FileText size={15} className="muted" />}
              <span className="palette-item-title">
                {item.title}
                {item.snippet && item.snippet.length > 0 && (
                  <span className="palette-item-snippet">
                    {item.snippet.map((part, i) =>
                      part.hit
                        ? <mark key={i}>{part.text}</mark>
                        : <span key={i}>{part.text}</span>)}
                  </span>
                )}
              </span>
              {item.sub && (
                <small className="palette-item-sub">
                  {item.kind === "note" && <Clock size={11} />}
                  {item.sub}
                </small>
              )}
            </button>
          ))}
          {!items.length && (
            <p className="muted palette-empty">Ничего не найдено</p>
          )}
        </div>

        <div className="palette-footer">
          <small className="muted">↑↓ выбор · Enter открыть · Esc закрыть</small>
        </div>
      </section>
    </div>
  )
}
