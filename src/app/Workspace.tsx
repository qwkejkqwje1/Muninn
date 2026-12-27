import { SidebarRail } from "../components/SidebarRail"
import type { Session } from "../core/crypto"
import type { Vault } from "../core/models"
import { useWorkspace } from "./use-workspace"
import MobileNav from "./views/MobileNav"
import NoteEditor from "./views/NoteEditor"
import NoteTabs from "./views/NoteTabs"
import Overlays from "./views/Overlays"
import PageView from "./views/PageView"
import SplitView from "./views/SplitView"

// Каркас разблокированного хранилища. Состояние — в use-workspace.ts,
// экраны — в views/.
export default function Workspace({
  initial,
  lock,
  trusted
}: {
  initial: Session
  lock: () => void | Promise<void>
  trusted: boolean
}) {
  const app = useWorkspace(initial, lock, trusted)
  const {
    drawer, setDrawer, active, assignNoteToSection, busy, cloudStats, create,
    createFromTemplate, railMini, setRailMini, folderTree, moveToFolder,
    dropFolder, vault, change, folder, foldersOpen, go, inboxCount,
    isNotesSection, openDaily, openTasks, page, sectionList, setFolder,
    setFolderDialog, setFoldersOpen, setPaletteOpen, setSettingsTab,
    setTemplateMenu, size, syncInfo, templateMenu, togglePinSection,
    useSplitPane, editor
  } = app

  return (
    <div className="app-shell">
      {drawer && (
        <div className="backdrop" onClick={() => setDrawer(false)} />
      )}

      {/* ── Левая навигационная панель (4 раздела + папки + теги) ── */}
      <SidebarRail
        active={active}
        assignNoteToSection={assignNoteToSection}
        busy={busy}
        cloudStats={cloudStats}
        create={create}
        createFromTemplate={createFromTemplate}
        drawer={drawer}
        mini={railMini}
        toggleMini={() => setRailMini(v => !v)}
        folderTree={folderTree}
        moveToFolder={moveToFolder}
        dropFolder={dropFolder}
        sectionPrefs={vault.sectionPrefs}
        setSectionPrefs={(sectionPrefs: Vault["sectionPrefs"]) =>
          void change(v => ({ ...v, sectionPrefs })).catch(() => {})}
        folder={folder}
        foldersOpen={foldersOpen}
        go={go}
        inboxCount={inboxCount}
        isNotesSection={isNotesSection}
        openDaily={openDaily}
        openTasks={openTasks}
        page={page}
        sectionList={sectionList}
        setDrawer={setDrawer}
        setFolder={setFolder}
        setFolderDialog={setFolderDialog}
        setFoldersOpen={setFoldersOpen}
        setPaletteOpen={setPaletteOpen}
        setSettingsTab={setSettingsTab}
        setTemplateMenu={setTemplateMenu}
        size={size}
        syncInfo={syncInfo}
        templateMenu={templateMenu}
        togglePinSection={togglePinSection}
        vault={vault}
      />

      {/* ── Основная рабочая область ── */}
      <main className="main-shell">
        <NoteTabs app={app} />
        {useSplitPane
          ? <SplitView app={app} />
          : <PageView app={app} />}
      </main>

      <MobileNav app={app} />
      <Overlays app={app} />
      {app.shareDialog}

      {editor && !useSplitPane && (
        <NoteEditor key={editor.id} app={app} note={editor} />
      )}
    </div>
  )
}
