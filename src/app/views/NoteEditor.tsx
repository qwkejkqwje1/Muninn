import type { Note } from "../../core/models"
import { Editor } from "../lazy-views"
import type { WorkspaceModel } from "../use-workspace"

// Редактор открытой заметки — в панели или поверх страницы.
export default function NoteEditor({ app, note, inline }: {
  app: WorkspaceModel
  note: Note
  inline?: boolean
}) {
  const {
    session, allTagNames, folders, notesById, editorBaseRef, closeEditor,
    putNow, vault, openNote, createTitled, renameNow, deleteForever,
    navHistory, goBack, goForward, setTabTitles
  } = app

  return (
    <Editor
      inline={inline}
      session={session}
      allTags={allTagNames}
      allFolders={folders}
      note={note}
      live={notesById.get(note.id)}
      onAbsorb={liveNote => {
        editorBaseRef.current = liveNote
      }}
      exists={notesById.has(note.id)}
      close={closeEditor}
      save={putNow}
      notes={vault.notes}
      onOpenNote={openNote}
      onCreateNote={createTitled}
      saveWithRename={renameNow}
      onDeleteForever={deleteForever}
      canBack={navHistory.index > 0}
      canForward={navHistory.index >= 0 && navHistory.index < navHistory.ids.length - 1}
      onBack={goBack}
      onForward={goForward}
      onDraftTitle={(id, title) =>
        setTabTitles(prev =>
          prev[id] === title ? prev : { ...prev, [id]: title })}
    />
  )
}
