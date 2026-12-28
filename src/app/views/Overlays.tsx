import type { PaletteCommand } from "../../components/CommandPalette"
import FolderDialog from "../../components/organization/FolderDialog"
import SectionDialog from "../../components/organization/SectionDialog"
import { sortNotes } from "../../core/note-display"
import {
  createFolder, moveFolder, moveFolderInto, setFolderColor, deleteFolder
} from "../../core/organization/folder-ops"
import { Conflicts, Gallery, CommandPalette, DailyCalendar, ShortcutsHelp } from "../lazy-views"
import type { WorkspaceModel } from "../use-workspace"

// Модальные диалоги, палитра и уведомление.
export default function Overlays({ app }: { app: WorkspaceModel }) {
  const {
    conflict, showConflicts, remoteDeviceName, busy, setConflict, run,
    applyConflicts, setShowConflicts, gallery, session, setGallery, toast,
    setToast, openEditor, folderDialog, active, vault, setFolderDialog,
    folderOp, followFolder, folder, setFolder, paletteOpen, recentIds,
    convertFolder, sectionDialog, setSectionDialog, createSectionByName,
    renameSectionByPath,
    addShortcut, deleteEmptySectionByName,
    create, openDaily, go, notesLayout, setNotesLayout, setTheme, openNote,
    setPaletteOpen, calendarOpen, setCalendarOpen, helpOpen, setHelpOpen,
    dailyFormat
  } = app

  return (
    <>
      {/* ── Модальные диалоги ── */}
      {conflict && showConflicts && (
        <Conflicts
          conflicts={conflict.result.conflicts}
          choices={conflict.choices}
          remoteDeviceName={remoteDeviceName || undefined}
          busy={busy}
          onChoice={(signature, choice) =>
            setConflict(current =>
              current
                ? { ...current, choices: { ...current.choices, [signature]: choice } }
                : current
            )
          }
          onApply={() => run(applyConflicts())}
          onLater={() => setShowConflicts(false)}
        />
      )}

      {gallery && (
        <Gallery
          session={session}
          images={gallery.images}
          index={gallery.index}
          close={() => setGallery(null)}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <button onClick={() => { toast.undo!(); setToast(null) }}>Вернуть</button>
          )}
          {toast.note && (
            <button
              onClick={() => {
                openEditor(toast.note!)
                setToast(null)
              }}
            >
              Открыть
            </button>
          )}
          <button onClick={() => setToast(null)} aria-label="Закрыть">×</button>
        </div>
      )}

      {folderDialog && (
        <FolderDialog
          state={folderDialog}
          vault={{
            notes: vault.notes, folders: vault.folders,
            sectionPrefs: vault.sectionPrefs
          }}
          onClose={() => setFolderDialog(null)}
          onCreate={(parent, name) =>
            folderOp(v =>
              createFolder(v, parent ? parent + "/" + name.trim() : name.trim())
            )
          }
          onRename={(path, name) => {
            const parent = path.split("/").slice(0, -1).join("/")
            const target = parent ? parent + "/" + name.trim() : name.trim()
            folderOp(v => moveFolder(v, path, target))
            followFolder(path, target)
          }}
          onMove={(path, parent) => {
            const leaf = path.split("/").pop()!
            const target = parent ? parent + "/" + leaf : leaf
            folderOp(v => moveFolderInto(v, path, parent))
            followFolder(path, target)
          }}
          onColor={(path, color) => folderOp(v => setFolderColor(v, path, color))}
          onDelete={(path, mode) => {
            folderOp(v => deleteFolder(v, path, mode))
            if (folder === path || folder.startsWith(path + "/")) setFolder("")
          }}
          onConvert={(path, intoSection) => convertFolder(path, intoSection)}
        />
      )}

      {sectionDialog && (
        <SectionDialog
          state={sectionDialog}
          vault={{
            notes: vault.notes, folders: vault.folders,
            sectionPrefs: vault.sectionPrefs
          }}
          onClose={() => setSectionDialog(null)}
          onCreate={name => createSectionByName(name)}
          onAddToFolder={(section, target) => addShortcut(section, target)}
          onDeleteEmpty={section => deleteEmptySectionByName(section)}
          onRename={(section, target) =>
            renameSectionByPath(section, target)}
        />
      )}

      {calendarOpen && (
        <DailyCalendar
          notes={vault.notes}
          dailyFormat={dailyFormat}
          openDailyOn={date => openDaily(date)}
          openNote={openNote}
          close={() => setCalendarOpen(false)}
        />
      )}

      {helpOpen && <ShortcutsHelp close={() => setHelpOpen(false)} />}

      {paletteOpen && (
        <CommandPalette
          notes={sortNotes(active, { field: "updated", dir: "desc", pinnedFirst: true })}
          recentIds={recentIds}
          commands={([
            { id: "new", label: "Новая заметка", hint: "N", run: create },
            { id: "daily", label: "Заметка дня (Сегодня)", hint: "Дневник", run: () => openDaily() },
            { id: "calendar", label: "Календарь заметок", hint: "Дневник", run: () => setCalendarOpen(true) },
            { id: "help", label: "Клавиши и поиск", hint: "?", run: () => setHelpOpen(true) },
            { id: "go-inbox", label: "Входящие (без раздела)", hint: "Раздел", run: () => { go("cards"); setFolder("__inbox__") } },
            { id: "go-notes", label: "Все заметки", hint: "Раздел", run: () => go("cards") },
            { id: "go-tasks", label: "Задачи", hint: "Раздел", run: () => go("tasks") },
            { id: "go-graph", label: "Граф знаний", hint: "Раздел", run: () => go("graph") },
            { id: "go-settings", label: "Настройки", hint: "Раздел", run: () => go("settings") },
            {
              id: "toggle-layout",
              label:
                notesLayout === "split"
                  ? "Режим: Плотные карточки (Keep)"
                  : "Режим: Две панели (Obsidian)",
              hint: "Вид",
              run: () => setNotesLayout(v => (v === "split" ? "grid" : "split"))
            },
            {
              id: "theme-ember",
              label: "Тема: Graphite (тёмная)",
              hint: "Оформление",
              run: () => setTheme("ember")
            },
            {
              id: "theme-paper",
              label: "Тема: Paper (светлая)",
              hint: "Оформление",
              run: () => setTheme("paper")
            },
            {
              id: "theme-oled",
              label: "Тема: OLED (чёрная)",
              hint: "Оформление",
              run: () => setTheme("oled")
            }
          ] satisfies PaletteCommand[])}
          onOpenNote={openNote}
          onClose={() => setPaletteOpen(false)}
        />
      )}
    </>
  )
}
