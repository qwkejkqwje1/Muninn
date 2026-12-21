import { useState } from "react"
import { Folder, Hash, Inbox, Pin } from "lucide-react"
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
  onDropNote
}: SectionListProps) {
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  function handleDragOver(e: React.DragEvent, path: string) {
    if (e.dataTransfer.types.includes("application/x-muninn-note")) {
      e.preventDefault()
      if (dropTarget !== path) setDropTarget(path)
    }
  }

  function handleDrop(e: React.DragEvent, path: string) {
    const noteId = e.dataTransfer.getData("application/x-muninn-note")
    setDropTarget(null)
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
        <Inbox size={16} className="muted" />
        <span className="section-row-name">Входящие</span>
        {inboxCount > 0 && <span className="rail-count">{inboxCount}</span>}
      </button>

      {sections.map((node, index) => {
        const active =
          selected !== null &&
          selected !== "__inbox__" &&
          selected.toLowerCase() === node.path.toLowerCase()
        const color =
          node.color && node.color !== "default"
            ? COLOR_HEX[node.color]
            : PALETTE[index % PALETTE.length]

        return (
          <div
            key={node.path}
            className={
              "section-row" +
              (active ? " is-active" : "") +
              (dropTarget === node.path ? " is-drop" : "")
            }
            style={{ paddingInlineStart: 8 + node.depth * 14 }}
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
              {node.isFolder ? (
                <Folder size={16} color={color} strokeWidth={1.9} />
              ) : (
                <Hash size={16} color={color} strokeWidth={2} />
              )}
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
          </div>
        )
      })}
    </nav>
  )
}
