import { useMemo, useState } from "react"
import { X } from "lucide-react"

import {
  folderOptions,
  type DeleteMode,
  type FolderColor,
  type FolderTreeNode,
  type FolderVault
} from "../../core/organization/folder-ops"
import {
  previewConvertFolder, type SectionVault
} from "../../core/organization/sections"

export type FolderDialogState =
  | { mode: "create"; node: FolderTreeNode | null }
  | { mode: "rename" | "move" | "color" | "delete"; node: FolderTreeNode }
  // 1.0.12: превращение папки в раздел, optionally внутрь раздела.
  | { mode: "convert"; path: string; intoSection?: string }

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
  delete: "Удалить папку",
  convert: "Превратить папку в раздел"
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
  onConvert,
  onClose
}: {
  state: FolderDialogState
  vault: FolderVault & SectionVault
  onCreate: (parent: string, name: string) => void
  onRename: (path: string, name: string) => void
  onMove: (path: string, parent: string) => void
  onColor: (path: string, color: FolderColor | undefined) => void
  onDelete: (path: string, mode: DeleteMode) => void
  onConvert: (path: string, intoSection?: string) => void
  onClose: () => void
}) {
  const node = state.mode === "convert" ? null : state.node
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

        {state.mode === "convert" && (() => {
          let preview
          try {
            preview = previewConvertFolder(vault, state.path, state.intoSection)
          } catch (failure) {
            return (
              <p className="error">
                {failure instanceof Error ? failure.message : "Не получится."}
              </p>
            )
          }
          return (
            <>
              <p>
                Папка «{preview.path}» исчезнет, а её заметки перейдут
                во «Входящие» с меткой «{preview.target}»
                {preview.nested > 0 &&
                  <> (подпапки — вложенными метками «{preview.target}/…»)</>}.
              </p>
              <p className="muted">
                Затронуто заметок: прямо в папке {preview.direct},
                в подпапках {preview.nested}
                {preview.trashed > 0 &&
                  <>, в корзине {preview.trashed} (тоже получат метку)</>}.
                {preview.empty && " Папка пустая: получится пустой раздел."}
              </p>
              {preview.merges && (
                <p className="muted">
                  Раздел «{preview.target}» уже есть: они сольются,
                  счётчики сложатся.
                </p>
              )}
              <small className="muted">
                Обновите Muninn на втором устройстве: старая версия
                при сохранении может стереть реестр разделов и ярлыки.
                Сами заметки и метки при этом не пропадут.
              </small>
            </>
          )
        })()}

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
              else if (state.mode === "convert")
                onConvert(state.path, state.intoSection)
              else onDelete(node!.path, deleteMode)
            })}
          >
            {state.mode === "create" ? "Создать"
              : state.mode === "rename" ? "Переименовать"
              : state.mode === "move" ? "Переместить"
              : state.mode === "convert" ? "Превратить в раздел"
              : "Удалить папку"}
          </button>
        )}
      </section>
    </div>
  )
}
