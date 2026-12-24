import { X } from "lucide-react"
import { noteTitle } from "../../core/models"
import type { WorkspaceModel } from "../use-workspace"

// Вкладки открытых заметок (десктоп).
export default function NoteTabs({ app }: { app: WorkspaceModel }) {
  const {
    isDesktop, openTabIds, notesById, tabTitles, editor, tabDrafts,
    openEditor, closeTabById
  } = app

  return (
    <>
        {isDesktop && openTabIds.length > 0 && (
          <div className="note-tabs" role="tablist" aria-label="Открытые заметки">
            {openTabIds.map(id => {
              const note = notesById.get(id)
              const title = tabTitles[id]?.trim()
                || (note
                  ? noteTitle(note)
                  : editor?.id === id
                    ? noteTitle(editor)
                    : "Новая заметка")
              return (
                <div
                  key={id}
                  role="tab"
                  aria-selected={editor?.id === id}
                  className={
                    "note-tab" +
                    (editor?.id === id ? " is-active" : "") +
                    (note?.archived || note?.deleted ? " is-muted" : "")
                  }
                  title={title}
                  onClick={() => {
                    const target = notesById.get(id) ?? tabDrafts.current.get(id)
                    if (target && editor?.id !== id) openEditor(target)
                  }}
                  onAuxClick={e => {
                    if (e.button === 1) {
                      e.preventDefault()
                      closeTabById(id)
                    }
                  }}
                >
                  <span className="note-tab-title">{title}</span>
                  <button
                    type="button"
                    className="note-tab-close"
                    aria-label={"Закрыть вкладку: " + title}
                    onClick={e => {
                      e.stopPropagation()
                      closeTabById(id)
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
    </>
  )
}
