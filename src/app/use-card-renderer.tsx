import { useRef, useCallback, useState } from "react"
import NoteCard from "../components/NoteCard"
import { confirmDialog } from "../components/ConfirmDialog"
import { useReminders } from "../components/reminders"
import { useCardSwipe } from "../components/shortcuts"
import type { Note } from "../core/models"
import type { Page } from "./pages"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"
import { useFilters } from "./use-filters"
import { useNavigation } from "./use-navigation"
import { useNoteActions } from "./use-note-actions"
import { useNotesIndex } from "./use-notes-index"
import { useTasks } from "./use-tasks"
import { useToast } from "./use-toast"
import { deferred } from "../components/lazy"

const ShareDialog = deferred(() => import("../components/ShareDialog").then(m => m.default))

// Карточка заметки, свайпы по ней и напоминания.
type Deps =
  Pick<ReturnType<typeof useNotesIndex>,
    "notesById"> &
  Pick<ReturnType<typeof useToast>,
    "setToast"> &
  Pick<ReturnType<typeof useNoteActions>,
    "patch" | "selectMode" | "bulk" | "deleteForever" | "colorMenuId" |
    "setColorMenuId"> &
  Pick<ReturnType<typeof useVaultStore>,
    "vault" | "session"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "openNote"> &
  Pick<ReturnType<typeof useFilters>,
    "selection" | "viewMode"> &
  Pick<ReturnType<typeof useTasks>,
    "toggleTask"> &
  Pick<ReturnType<typeof useNavigation>,
    "setFolder" | "page"> &
  {
    go: (p: Page) => void
  }

export function useCardRenderer({
  notesById, setToast, patch, vault, session, selectMode, openNote, bulk, selection,
  toggleTask, go, setFolder, deleteForever, viewMode, page, colorMenuId,
  setColorMenuId
}: Deps) {
  // Стабильные колбэки карточек: инлайн-стрелки в renderCard
  // пробивали React.memo NoteCard, и каждое изменение (удаление
  // одной заметки) перерисовывало все ~120 видимых карточек.
  const cardHandlersRef = useRef<any>(null)
  const [shareNote, setShareNote] = useState<Note | null>(null)
  useCardSwipe((id, action) => {
    const note = notesById.get(id)
    if (!note || note.deleted) return
    cardHandlersRef.current[action](note)
    if (action === "archive") {
      setToast({ text: note.archived ? "Возвращено из архива" : "Заметка в архиве",
        undo: () => patch({ ...note, archived: !note.archived }, { archived: note.archived }) })
    }
  })
  useReminders(vault.notes, note =>
    setToast({ text: "⏰ " + (note.title || "Напоминание"), note }))

  cardHandlersRef.current = {
    open: (note: Note, shiftKey: boolean) => {
      if (!selectMode) openNote(note)
      else if (shiftKey) bulk.selectRange(selection.map(x => x.id), note.id)
      else bulk.toggle(note.id)
    },
    toggleTask,
    selectTag: (tag: string) => { go("cards"); setFolder(tag) },
    setColor: (note: Note, color: Note["color"]) => patch(note, { color }),
    pin: (note: Note) => patch(note, { pinned: !note.pinned }),
    archive: (note: Note) => patch(note, { archived: !note.archived }),
    trash: (note: Note) => {
      patch(note, { deleted: true })
      setToast({ text: "Заметка в корзине", undo: () => patch({ ...note, deleted: true }, { deleted: false }) })
    },
    restore: (note: Note) => patch(note, { deleted: false }),
    share: (note: Note) => setShareNote(note),
    deleteForever: (id: string) => {
      void confirmDialog({
        title: "Удалить безвозвратно",
        message: "Удалить заметку безвозвратно? Восстановить её будет нельзя.",
        confirmLabel: "Удалить навсегда",
        danger: true
      }).then(ok => { if (ok) deleteForever(id) })
    }
  }
  const cardOnOpen = useCallback((n: Note, s: boolean) => cardHandlersRef.current.open(n, s), [])
  const cardOnToggleTask = useCallback((a: string, b: string) => cardHandlersRef.current.toggleTask(a, b), [])
  const cardOnSelectTag = useCallback((t: string) => cardHandlersRef.current.selectTag(t), [])
  const cardOnSetColor = useCallback((n: Note, c: Note["color"]) => cardHandlersRef.current.setColor(n, c), [])
  const cardOnTogglePin = useCallback((n: Note) => cardHandlersRef.current.pin(n), [])
  const cardOnToggleArchive = useCallback((n: Note) => cardHandlersRef.current.archive(n), [])
  const cardOnTrash = useCallback((n: Note) => cardHandlersRef.current.trash(n), [])
  const cardOnRestore = useCallback((n: Note) => cardHandlersRef.current.restore(n), [])
  const cardOnDeleteForever = useCallback((id: string) => cardHandlersRef.current.deleteForever(id), [])
  const cardOnShare = useCallback((n: Note) => cardHandlersRef.current.share(n), [])

  function renderCard(n: Note) {
    const isList = viewMode === "list" && page !== "feed" && page !== "home"
    return (
      <NoteCard
        key={n.id}
        note={n}
        isList={isList}
        isTrash={page === "trash" || n.deleted}
        selectMode={selectMode}
        selected={bulk.selected.has(n.id)}
        colorMenuOpen={colorMenuId === n.id}
        onOpen={cardOnOpen}
        onToggleTask={cardOnToggleTask}
        onSelectTag={cardOnSelectTag}
        onToggleColorMenu={setColorMenuId}
        onSetColor={cardOnSetColor}
        onTogglePin={cardOnTogglePin}
        onToggleArchive={cardOnToggleArchive}
        onTrash={cardOnTrash}
        onRestore={cardOnRestore}
        onDeleteForever={cardOnDeleteForever}
        onShare={cardOnShare}
      />
    )
  }

  const shareDialog = shareNote ? (
    <ShareDialog
      note={shareNote}
      session={session}
      onClose={() => setShareNote(null)}
    />
  ) : null

  return {
    renderCard,
    shareDialog
  }
}
