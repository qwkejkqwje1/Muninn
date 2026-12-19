import { useMemo, useState } from "react"
import { X } from "lucide-react"

import {
  folderOptions,
  type DeleteMode,
  type FolderColor,
  type FolderTreeNode,
  type FolderVault
} from "../../core/organization/folder-ops"

export type FolderDialogState =
  | { mode: "create"; node: FolderTreeNode | null }
  | { mode: "rename" | "move" | "color" | "delete"; node: FolderTreeNode }

const COLORS: [FolderColor, string][] = [
  ["default", "Без цвета"],
  ["violet", "Фиолетовый"],
  ["blue", "Синий"],
  ["green", "Зелёный"],
  ["amber", "Жёлтый"],
  ["rose", "Розовый"]
]

const TITLES = {
  create: "Новая папка",
  rename: "Переименовать папку",
  move: "Переместить папку",
  color: "Цвет папки",
  delete: "Удалить папку"
}

// Выбор папки для выпадающих списков: путь и дерево с отступами.
export function FolderPicker({
  vault,
  value,
  onChange,
  exclude,
  allowRoot = false
}: {
  vault: FolderVault
  value: string
  onChange: (path: string) => void
  // Папка и её потомки недоступны (нельзя переместить в себя).
  exclude?: string
  allowRoot?: boolean
}) {
  const options = useMemo(
    () => folderOptions(vault).filter(o =>
      !exclude || (o.path !== exclude && !o.path.startsWith(exclude + "/"))),
    [vault, exclude])

  return (
    <select value={value} onChange={e => onChange(e.target.value)}>
      {allowRoot && <option value="">Верхний уровень</option>}
      {options.map(o => (
        <option key={o.path} value={o.path}>{o.label}</option>
      ))}
    </select>
  )
}

export default function FolderDialog({
  state,
  vault,
  onCreate,
  onRename,
  onMove,
  onColor,
  onDelete,
  onClose
}: {
  state: FolderDialogState
  vault: FolderVault
  onCreate: (parent: string, name: string) => void
  onRename: (path: string, name: string) => void
  onMove: (path: string, parent: string) => void
  onColor: (path: string, color: FolderColor | undefined) => void
  onDelete: (path: string, mode: DeleteMode) => void
  onClose: () => void
}) {
  const node = state.node
  const [name, setName] = useState(
    state.mode === "rename" ? node!.name : "")
  const [parent, setParent] = useState(
    state.mode === "create" ? (node?.path ?? "") : "")
  const [deleteMode, setDeleteMode] =
    useState<DeleteMode>("keep-contents")
  const [error, setError] = useState("")

  function guard(action: () => void) {
    try {
      setError("")
      action()
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Не получилось.")
    }
  }

  const valid = state.mode === "create" || state.mode === "rename"
    ? name.trim().length > 0 && !name.includes("/")
    : true

  return (
    <div className="overlay" onClick={onClose}>
      <section
        className="folder-dialog"
        role="dialog"
        aria-label={TITLES[state.mode]}
        onClick={e => e.stopPropagation()}
      >
        <div className="row">
          <strong>{TITLES[state.mode]}</strong>
          <div className="spacer" />
          <button onClick={onClose} aria-label="Закрыть">
            <X size={20} />
          </button>
        </div>

        {node && (
          <p className="muted">
            {state.mode === "create" ? "Внутри: " : "Папка: "}{node.path}
          </p>
        )}

        {(state.mode === "create" || state.mode === "rename") && (
          <input
            autoFocus
            maxLength={100}
            placeholder="Название"
            value={name}
            onChange={e => setName(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && valid) {
                guard(() => state.mode === "create"
                  ? onCreate(parent, name)
                  : onRename(node!.path, name))
              }
            }}
          />
        )}

        {state.mode === "create" && (
          <label className="setting">
            Где создать
            <FolderPicker
              vault={vault} value={parent} onChange={setParent} allowRoot />
          </label>
        )}

        {state.mode === "move" && (
          <label className="setting">
            Новое место
            <FolderPicker
              vault={vault}
              value={parent}
              onChange={setParent}
              exclude={node!.path}
              allowRoot
            />
          </label>
        )}

        {state.mode === "color" && (
          <div className="folder-colors">
            {COLORS.map(([color, label]) => (
              <button
                key={color}
                type="button"
                className={node!.color === color ||
                  (!node!.color && color === "default") ? "nav-active" : ""}
                onClick={() => {
                  onColor(node!.path, color === "default" ? undefined : color)
                  onClose()
                }}
              >
                <span className="folder-dot" data-color={color} /> {label}
              </button>
            ))}
          </div>
        )}

        {state.mode === "delete" && (
          <>
            <label className="check">
              <input
                type="radio"
                checked={deleteMode === "keep-contents"}
                onChange={() => setDeleteMode("keep-contents")}
              />
              Оставить заметки: они переедут на уровень выше
            </label>
            <label className="check">
              <input
                type="radio"
                checked={deleteMode === "trash-contents"}
                onChange={() => setDeleteMode("trash-contents")}
              />
              Отправить {node!.totalCount} заметок в корзину
            </label>
            <small className="muted">
              Ничего не стирается безвозвратно: корзину очищаете
              только вы.
            </small>
          </>
        )}

        {error && <p className="error">{error}</p>}

        {state.mode !== "color" && (
          <button
            className={state.mode === "delete" ? "outlined" : "primary"}
            disabled={!valid}
            onClick={() => guard(() => {
              if (state.mode === "create") onCreate(parent, name)
              else if (state.mode === "rename") onRename(node!.path, name)
              else if (state.mode === "move") onMove(node!.path, parent)
              else onDelete(node!.path, deleteMode)
            })}
          >
            {state.mode === "create" ? "Создать"
              : state.mode === "rename" ? "Переименовать"
              : state.mode === "move" ? "Переместить"
              : "Удалить папку"}
          </button>
        )}
      </section>
    </div>
  )
}
