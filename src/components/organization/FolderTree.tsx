import { useState } from "react"
import { Folder } from "lucide-react"

import type {
  FolderColor,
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
  // удаление. Без обработчика список остаётся только для просмотра.
  onAction?: (action: FolderAction, node: FolderTreeNode) => void
  onMoveFolder?: (path: string, parent: string) => void
}

const ACTIONS: [FolderAction, string][] = [
  ["create", "Новая подпапка"],
  ["rename", "Переименовать"],
  ["move", "Переместить…"],
  ["color", "Цвет"],
  ["delete", "Удалить…"]
]

// Палитра прототипа: терракота, синий, фиолетовый, зелёный, янтарный.
// Папке без заданного цвета цвет назначается по кругу из этой палитры.
const PALETTE = ["#d88861", "#7b99be", "#9c87c7", "#81a48a", "#d5aa53"]

const COLOR_HEX: Record<Exclude<FolderColor, "default">, string> = {
  violet: "#9c87c7",
  blue: "#7b99be",
  green: "#81a48a",
  amber: "#d5aa53",
  rose: "#cf7d8c"
}

interface FlatFolder {
  node: FolderTreeNode
  depth: number
}

// Плоский список как в прототипе: вложенные папки идут следом за
// родителем с лёгким отступом, дерево не сворачивается.
function flatten(nodes: FolderTreeNode[], depth = 0): FlatFolder[] {
  return nodes.flatMap(node => [
    { node, depth },
    ...flatten(node.children, depth + 1)
  ])
}

export function FolderTree({
  nodes,
  selected,
  onSelect,
  onMoveNotes,
  onAction,
  onMoveFolder
}: FolderTreeProps) {
  const [menu, setMenu] = useState<string | null>(null)
  const [closed, setClosed] = useState<string[]>([])
  const flat = flatten(nodes).filter(({ node }) =>
    !closed.some(path => node.path.startsWith(path + "/")))

  function renderRow({ node, depth }: FlatFolder, index: number) {
    const color =
      node.color && node.color !== "default"
        ? COLOR_HEX[node.color]
        : PALETTE[index % PALETTE.length]

    return (
      <li key={node.path}>
        <div
          className="folder-row"
          data-selected={selected === node.path}
          data-empty={node.empty}
          style={{ paddingInlineStart: 13 + depth * 16 }}
          title={node.path}
          draggable={Boolean(onMoveFolder)}
          onDragStart={event =>
            event.dataTransfer.setData("application/x-muninn-folder", node.path)}
          onContextMenu={event => {
            if (!onAction) return
            event.preventDefault()
            setMenu(node.path)
          }}
          onDragOver={event => {
            if (onMoveFolder &&
                event.dataTransfer.types.includes("application/x-muninn-folder")) {
              event.preventDefault()
            }
            if (
              onMoveNotes &&
              event.dataTransfer.types.includes("application/x-muninn-notes")
            ) {
              event.preventDefault()
            }
          }}
          onDrop={event => {
            const moved = event.dataTransfer.getData("application/x-muninn-folder")
            if (moved) {
              event.preventDefault()
              // Нельзя переносить папку в саму себя или в свою подпапку.
              if (moved !== node.path && !node.path.startsWith(moved + "/")) {
                onMoveFolder?.(moved, node.path)
              }
              return
            }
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
          {node.children.length > 0 && (
            <button
              type="button"
              className="folder-twist"
              aria-label={"Свернуть или развернуть " + node.name}
              aria-expanded={!closed.includes(node.path)}
              onClick={() => setClosed(list => list.includes(node.path)
                ? list.filter(p => p !== node.path) : [...list, node.path])}
            >
              {closed.includes(node.path) ? "▸" : "▾"}
            </button>
          )}
          <button
            type="button"
            className="folder-name"
            title={node.path}
            onClick={() => onSelect(node.path)}
          >
            <Folder
              size={19}
              color={color}
              fill={color + "24"}
              strokeWidth={1.8}
              aria-hidden="true"
            />
            <span>{node.name}</span>
          </button>

          <span className="folder-count">{node.totalCount}</span>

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
      </li>
    )
  }

  return (
    <nav aria-label="Папки">
      <ul className="folder-tree">{flat.map(renderRow)}</ul>
    </nav>
  )
}
