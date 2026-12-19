import { useState } from "react"

import type {
  FolderTreeNode
} from "../../core/organization/folder-ops"

export type FolderAction =
  | "create"
  | "rename"
  | "move"
  | "color"
  | "delete"

interface FolderTreeProps {
  nodes: FolderTreeNode[]
  selected: string | null
  onSelect: (folder: string) => void
  onMoveNotes?: (ids: string[], folder: string) => void
  // Действия над папкой: подпапка, переименование, перенос, цвет,
  // удаление. Без обработчика дерево остаётся только для просмотра.
  onAction?: (action: FolderAction, node: FolderTreeNode) => void
}

const ACTIONS: [FolderAction, string][] = [
  ["create", "Новая подпапка"],
  ["rename", "Переименовать"],
  ["move", "Переместить…"],
  ["color", "Цвет"],
  ["delete", "Удалить…"]
]

export function FolderTree({
  nodes,
  selected,
  onSelect,
  onMoveNotes,
  onAction
}: FolderTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [menu, setMenu] = useState<string | null>(null)

  function toggle(path: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // Выбранная папка раскрывает всех своих предков.
  const open = new Set(expanded)
  if (selected) {
    const parts = selected.split("/")
    for (let i = 1; i < parts.length; i++) {
      open.add(parts.slice(0, i).join("/"))
    }
  }

  function renderNode(node: FolderTreeNode) {
    const isOpen = open.has(node.path)

    return (
      <li key={node.path}>
        <div
          className="folder-row"
          data-selected={selected === node.path}
          data-empty={node.empty}
          onDragOver={event => {
            if (
              onMoveNotes &&
              event.dataTransfer.types.includes("application/x-muninn-notes")
            ) {
              event.preventDefault()
            }
          }}
          onDrop={event => {
            if (!onMoveNotes) return
            const raw = event.dataTransfer.getData("application/x-muninn-notes")
            if (!raw) return
            event.preventDefault()
            event.stopPropagation()
            try {
              const ids: unknown = JSON.parse(raw)
              if (
                Array.isArray(ids) &&
                ids.length <= 10000 &&
                ids.every(id => typeof id === "string" && id.length <= 128)
              ) {
                onMoveNotes(ids, node.path)
              }
            } catch {
              return
            }
          }}
        >
          {node.children.length > 0 ? (
            <button
              type="button"
              onClick={() => toggle(node.path)}
              aria-expanded={isOpen}
              aria-label={isOpen ? "Свернуть" : "Развернуть"}
            >
              {isOpen ? "▾" : "▸"}
            </button>
          ) : (
            <span className="folder-spacer" />
          )}

          <button
            type="button"
            className="folder-name"
            onClick={() => onSelect(node.path)}
          >
            <span
              className="folder-dot"
              data-color={node.color ?? "default"}
              aria-hidden="true"
            />
            {node.name}
          </button>

          <span className="folder-count">
            {node.empty ? "пусто" : node.totalCount}
          </span>

          {onAction && (
            <button
              type="button"
              className="folder-more"
              aria-label={"Действия с папкой " + node.name}
              aria-expanded={menu === node.path}
              onClick={() => setMenu(menu === node.path ? null : node.path)}
            >
              ⋯
            </button>
          )}
        </div>

        {onAction && menu === node.path && (
          <div className="folder-actions" role="menu">
            {ACTIONS.map(([action, label]) => (
              <button
                key={action}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null)
                  onAction(action, node)
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {isOpen && node.children.length > 0 && (
          <ul>{node.children.map(renderNode)}</ul>
        )}
      </li>
    )
  }

  return (
    <nav aria-label="Папки">
      <ul className="folder-tree">{nodes.map(renderNode)}</ul>
    </nav>
  )
}
