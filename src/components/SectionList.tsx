import { SECTION_ICONS, iconFor, sortSections, type SectionPrefs, type SectionSort } from "./section-icons"
import { useState } from "react"
import { Folder, Inbox, Pin, Tag } from "lucide-react"
import type { SectionNode } from "../core/navigation"

interface SectionListProps {
  sections: SectionNode[]
  inboxCount: number
  selected: string | null // null = all, "__inbox__" = untagged/unfiled, or section path
  onSelect: (path: string) => void
  onTogglePin: (path: string) => void
  onDropNote: (noteId: string, sectionPath: string) => void
}

const PALETTE = ["#e08250", "#6ea8d8", "#9874f5", "#6cc293", "#deb552"]
const COLOR_HEX: Record<string, string> = {
  violet: "#9874f5",
  blue: "#6ea8d8",
  green: "#6cc293",
  amber: "#deb552",
  rose: "#e86c8f"
}

export default function SectionList({
  sections,
  inboxCount,
  selected,
  onSelect,
  onTogglePin,
  onDropNote,
  prefs = {},
  onPrefs
}: SectionListProps & {
  prefs?: SectionPrefs
  onPrefs?: (prefs: SectionPrefs) => void
}) {
  const [picking, setPicking] = useState<string | null>(null)
  const sortMode: SectionSort =
    prefs.sort ?? (prefs.order?.length ? "custom" : "alpha")
  const ordered = sortSections(sections, prefs)

  function setSort(sort: SectionSort) {
    // Переход в пользовательский режим фиксирует видимый
    // порядок как стартовый, чтобы перетаскивание не прыгало.
    const order = sort === "custom" && !prefs.order?.length
      ? ordered.map(n => n.path.toLowerCase())
      : prefs.order
    onPrefs?.({ ...prefs, sort, order })
  }

  // Перетащили раздел на соседний: ставим перед ним или после него.
  function reorder(moved: string, target: string) {
    const paths = ordered.map(n => n.path.toLowerCase())
    const from = paths.indexOf(moved), to = paths.indexOf(target)
    if (from < 0 || to < 0 || from === to) return
    paths.splice(to, 0, ...paths.splice(from, 1))
    onPrefs?.({ ...prefs, order: paths })
  }
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  function handleDragOver(e: React.DragEvent, path: string) {
    if (e.dataTransfer.types.includes("application/x-muninn-note") ||
        e.dataTransfer.types.includes("application/x-muninn-section")) {
      e.preventDefault()
      if (dropTarget !== path) setDropTarget(path)
    }
  }

  function handleDrop(e: React.DragEvent, path: string) {
    const noteId = e.dataTransfer.getData("application/x-muninn-note")
    setDropTarget(null)
    const moved = e.dataTransfer.getData("application/x-muninn-section")
    if (moved) {
      e.preventDefault()
      reorder(moved, path.toLowerCase())
      return
    }
    if (!noteId) return
    e.preventDefault()
    e.stopPropagation()
    onDropNote(noteId, path)
  }

  return (
    <nav className="section-list" aria-label="Разделы">
      <button
        type="button"
        className={
          "section-row" + (selected === "__inbox__" ? " is-active" : "")
        }
        onClick={() => onSelect("__inbox__")}
      >
        <Inbox size={15} className="muted" />
        <span className="section-row-name">Входящие</span>
        {inboxCount > 0 && <span className="rail-count">{inboxCount}</span>}
      </button>

      <div className="section-sort-row" role="group" aria-label="Сортировка разделов">
        {([
          ["alpha", "А–Я", "По алфавиту"],
          ["count", "По числу", "По количеству заметок"],
          ["custom", "Своя", "Пользовательская: перетаскиванием"]
        ] as [SectionSort, string, string][]).map(([mode, label, title]) => (
          <button
            key={mode}
            type="button"
            title={title}
            aria-pressed={sortMode === mode}
            className={"section-sort" + (sortMode === mode ? " is-active" : "")}
            onClick={() => setSort(mode)}
          >
            {label}
          </button>
        ))}
      </div>

      {ordered.map(node => {
        const key = node.path.toLowerCase()
        const Icon = node.isFolder ? Folder : iconFor(node.name, prefs.icons?.[key])
        // Цвет по названию: не меняется при перестановке.
        const hash = [...key].reduce((n, c) => n + c.charCodeAt(0), 0)
        const active =
          selected !== null &&
          selected !== "__inbox__" &&
          selected.toLowerCase() === node.path.toLowerCase()
        const color =
          node.color && node.color !== "default"
            ? COLOR_HEX[node.color]
            : PALETTE[hash % PALETTE.length]

        return (
          <div
            key={node.path}
            className={
              "section-row" +
              (active ? " is-active" : "") +
              (dropTarget === node.path ? " is-drop" : "")
            }
            style={{ paddingInlineStart: 8 + node.depth * 14 }}
            draggable={sortMode === "custom"}
            onDragStart={e => e.dataTransfer.setData("application/x-muninn-section", key)}
            onDragOver={e => handleDragOver(e, node.path)}
            onDragLeave={() => {
              if (dropTarget === node.path) setDropTarget(null)
            }}
            onDrop={e => handleDrop(e, node.path)}
          >
            <button
              type="button"
              className="section-row-btn"
              title={node.path}
              onClick={() => onSelect(node.path)}
            >
              <span
                className="section-icon"
                title="Выбрать значок"
                onClick={e => {
                  e.stopPropagation()
                  setPicking(picking === key ? null : key)
                }}
              >
                <Icon size={15} color={color} strokeWidth={1.8} />
              </span>
              <span className="section-row-name">{node.name}</span>
            </button>

            <span className="rail-count">{node.count}</span>

            <button
              type="button"
              className={"section-pin-btn" + (node.pinned ? " is-pinned" : "")}
              title={node.pinned ? "Открепить раздел" : "Закрепить раздел наверху"}
              aria-label={node.pinned ? "Открепить раздел" : "Закрепить раздел"}
              onClick={e => {
                e.stopPropagation()
                onTogglePin(node.path)
              }}
            >
              <Pin size={12} />
            </button>
            {picking === key && (
              <div className="icon-picker" role="menu">
                {Object.entries(SECTION_ICONS).map(([name, Choice]) => (
                  <button key={name} type="button" aria-label={name}
                    onClick={() => {
                      onPrefs?.({ ...prefs, icons: { ...prefs.icons, [key]: name } })
                      setPicking(null)
                    }}>
                    <Choice size={17} color={color} strokeWidth={1.8} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </nav>
  )
}
