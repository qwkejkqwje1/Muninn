import { useState } from "react"
import { Folder, Tag } from "lucide-react"
import { protectedFolderReason } from "../../core/organization/sections"

import type {
  FolderColor,
  FolderTreeNode
} from "../../core/organization/folder-ops"

export type FolderAction =
  | "create"
  | "rename"
  | "move"
  | "color"
  | "convert"
  | "delete"

// 1.0.12: ярлык раздела внутри папки (только навигация).
export interface SectionShortcut {
  path: string
  name: string
  count: number
  parentFolder: string
}

interface FolderTreeProps {
  nodes: FolderTreeNode[]
  selected: string | null
  onSelect: (folder: string) => void
  onMoveNotes?: (ids: string[], folder: string) => void
  // Действия над папкой: подпапка, переименование, перенос, цвет,
  // удаление. Без обработчика список остаётся только для просмотра.
  onAction?: (action: FolderAction, node: FolderTreeNode) => void
  onMoveFolder?: (path: string, parent: string) => void
  // Ярлыки разделов по пути папки-родителя, после подпапок.
  shortcuts?: Record<string, SectionShortcut[]>
  onSelectSection?: (path: string) => void
  onRemoveShortcut?: (section: string) => void
  // Раздел перетащили на папку: повесить ярлык.
  onDropSection?: (section: string, folder: string) => void
}

const ACTIONS: [FolderAction, string][] = [
  ["create", "Новая подпапка"],
  ["rename", "Переименовать"],
  ["move", "Переместить…"],
  ["color", "Цвет"],
  ["convert", "Превратить в раздел…"],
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

type FlatRow =
  | { kind: "folder"; node: FolderTreeNode; depth: number }
  | { kind: "shortcut"; shortcut: SectionShortcut; depth: number }

// Плоский список как в прототипе: вложенные папки идут следом за
// родителем с лёгким отступом; ярлыки разделов — после подпапок.
function flatten(
  nodes: FolderTreeNode[],
  shortcuts: Record<string, SectionShortcut[]> = {},
  depth = 0
): FlatRow[] {
  return nodes.flatMap(node => [
    { kind: "folder" as const, node, depth },
    ...flatten(node.children, shortcuts, depth + 1),
    ...(shortcuts[node.path] ?? []).map(shortcut => ({
      kind: "shortcut" as const, shortcut, depth: depth + 1
    }))
  ])
}

export function FolderTree({
  nodes,
  selected,
  onSelect,
  onMoveNotes,
  onAction,
  onMoveFolder,
  shortcuts = {},
  onSelectSection,
  onRemoveShortcut,
  onDropSection
}: FolderTreeProps) {
  const [menu, setMenu] = useState<string | null>(null)
  const [closed, setClosed] = useState<string[]>([])
  const flat = flatten(nodes, shortcuts).filter(row => {
    const path = row.kind === "folder"
      ? row.node.path
      : row.shortcut.parentFolder + "/\u0000" + row.shortcut.path
    return !closed.some(closedPath =>
      path.startsWith(closedPath + "/") &&
      !(row.kind === "folder" && row.node.path === closedPath))
  })

  function renderShortcut(
    { shortcut, depth }: Extract<FlatRow, { kind: "shortcut" }>
  ) {
    const menuKey = "shortcut:" + shortcut.parentFolder + "/" + shortcut.path
    return (
      <li key={menuKey}>
        <div
          className="folder-row folder-shortcut-row"
          data-selected={selected === shortcut.path}
          style={{ paddingInlineStart: 13 + depth * 16 }}
          title={"Раздел «" + shortcut.path + "» (ярлык в папке)"}
          onContextMenu={event => {
            if (!onRemoveShortcut) return
            event.preventDefault()
            setMenu(menuKey)
          }}
        >
          <button
            type="button"
            className="folder-name"
            onClick={() => onSelectSection?.(shortcut.path)}
          >
            <Tag size={16} aria-hidden="true" />
            <span>{shortcut.name}</span>
          </button>
          <span className="folder-count">{shortcut.count}</span>
          {onRemoveShortcut && (
            <button
              type="button"
              className="folder-more"
              aria-label={"Действия с ярлыком раздела " + shortcut.name}
              aria-expanded={menu === menuKey}
              onClick={() => setMenu(menu === menuKey ? null : menuKey)}
            >
              ⋯
            </button>
          )}
        </div>
        {onRemoveShortcut && menu === menuKey && (
          <div className="folder-actions" role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null)
                onRemoveShortcut(shortcut.path)
              }}
            >
              Убрать из папки
            </button>
          </div>
        )}
      </li>
    )
  }

  function renderRow(row: FlatRow, index: number) {
    if (row.kind === "shortcut") return renderShortcut(row)
    const { node, depth } = row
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
            if (
              onDropSection &&
              event.dataTransfer.types.includes("application/x-muninn-section")
            ) {
              event.preventDefault()
            }
          }}
          onDrop={event => {
            const section =
              event.dataTransfer.getData("application/x-muninn-section")
            if (section && onDropSection) {
              event.preventDefault()
              event.stopPropagation()
              onDropSection(section, node.path)
              return
            }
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
          {(node.children.length > 0 ||
            (shortcuts[node.path]?.length ?? 0) > 0) && (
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
            {ACTIONS.map(([action, label]) => {
              const reason = action === "convert"
                ? protectedFolderReason(node.path)
                : null
              return (
                <button
                  key={action}
                  type="button"
                  role="menuitem"
                  disabled={Boolean(reason)}
                  title={reason ?? undefined}
                  onClick={() => {
                    setMenu(null)
                    onAction(action, node)
                  }}
                >
                  {label}
                </button>
              )
            })}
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
