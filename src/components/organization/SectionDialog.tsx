import { useMemo, useState } from "react"
import { X } from "lucide-react"

import {
  folderOptions, INBOX_FOLDER
} from "../../core/organization/folder-ops"
import {
  emptySectionBlocker, type SectionVault
} from "../../core/organization/sections"

// 1.0.12: создание раздела руками, ярлык раздела внутри папки
// и удаление пустого раздела из реестра.
export type SectionDialogState =
  | { mode: "create" }
  | { mode: "add-to-folder"; section: string }
  | { mode: "delete-empty"; section: string }

export default function SectionDialog({
  state,
  vault,
  onCreate,
  onAddToFolder,
  onDeleteEmpty,
  onClose
}: {
  state: SectionDialogState
  vault: SectionVault
  onCreate: (name: string) => void
  onAddToFolder: (section: string, folder: string) => void
  onDeleteEmpty: (section: string) => void
  onClose: () => void
}) {
  const [name, setName] = useState("")
  const folders = useMemo(
    () => folderOptions(vault).filter(o => o.path !== INBOX_FOLDER),
    [vault])
  const [folder, setFolder] = useState(folders[0]?.path ?? "")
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

  const blocker = state.mode === "delete-empty"
    ? emptySectionBlocker(vault, state.section)
    : null
  const nestedEmpty = state.mode === "delete-empty"
    ? (vault.sectionPrefs?.empty ?? []).filter(p =>
        p.toLowerCase().startsWith(state.section.toLowerCase() + "/"))
    : []

  const valid = state.mode === "create"
    ? name.trim().length > 0
    : state.mode === "delete-empty"
      ? !blocker
      : folder.length > 0

  const title = state.mode === "create"
    ? "Новый раздел"
    : state.mode === "delete-empty"
      ? "Удалить пустой раздел"
      : "Добавить раздел в папку"

  return (
    <div className="overlay" onClick={onClose}>
      <section
        className="folder-dialog"
        role="dialog"
        aria-label={title}
        onClick={e => e.stopPropagation()}
      >
        <div className="row">
          <strong>{title}</strong>
          <div className="spacer" />
          <button onClick={onClose} aria-label="Закрыть">
            <X size={20} />
          </button>
        </div>

        {state.mode === "create" ? (
          <>
            <input
              autoFocus
              maxLength={100}
              placeholder="Название, вложенный — через /"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && valid)
                  guard(() => onCreate(name))
              }}
            />
            <small className="muted">
              Пустой раздел сохранится и переживёт перезагрузку.
              Заметки из него получат метку раздела.
            </small>
          </>
        ) : state.mode === "delete-empty" ? (
          blocker ? (
            <p className="muted">{blocker}</p>
          ) : (
            <>
              <p>
                Заметок в разделе «{state.section}» нет. Удалится
                только сам раздел
                {vault.sectionPrefs?.parents?.[
                  state.section.toLowerCase()]
                  ? " и его ярлык в папке"
                  : ""}
                {nestedEmpty.length > 0
                  ? `, вместе с пустыми подразделами: ${nestedEmpty.join(", ")}`
                  : ""}.
              </p>
              <small className="muted">
                Заметки не трогаются: удалять здесь нечего, кроме
                записи в реестре разделов.
              </small>
            </>
          )
        ) : (
          <>
            <p className="muted">Раздел: {state.section}</p>
            {folders.length ? (
              <label className="setting">
                Папка
                <select
                  value={folder}
                  onChange={e => setFolder(e.target.value)}
                >
                  {folders.map(o => (
                    <option key={o.path} value={o.path}>{o.label}</option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="muted">
                Папок пока нет: сначала создайте папку кнопкой «+»
                у заголовка «Папки».
              </p>
            )}
            <small className="muted">
              В папке появится ярлык раздела для быстрой навигации.
              Заметки и метки не меняются, раздел останется и в
              списке «Разделы».
            </small>
          </>
        )}

        {error && <p className="error">{error}</p>}

        <button
          className={state.mode === "delete-empty" ? "outlined" : "primary"}
          disabled={!valid}
          onClick={() => guard(() => state.mode === "create"
            ? onCreate(name)
            : state.mode === "delete-empty"
              ? onDeleteEmpty(state.section)
              : onAddToFolder(state.section, folder))}
        >
          {state.mode === "create" ? "Создать раздел"
            : state.mode === "delete-empty" ? "Удалить раздел"
            : "Добавить в папку"}
        </button>
      </section>
    </div>
  )
}
