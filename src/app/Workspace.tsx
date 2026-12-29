import { Menu, PanelLeftClose, PanelLeftOpen, Plus, Search, X }
  from "lucide-react"
import { SidebarRail } from "../components/SidebarRail"
import RavenLogo from "../components/RavenLogo"
import type { Session } from "../core/crypto"
import type { Vault } from "../core/models"
import { useWorkspace } from "./use-workspace"
import MobileNav from "./views/MobileNav"
import NoteEditor from "./views/NoteEditor"
import NoteTabs from "./views/NoteTabs"
import Overlays from "./views/Overlays"
import PageView from "./views/PageView"
import SplitView from "./views/SplitView"
import ScreenLock from "../components/ScreenLock"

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
    openConvertFolder, setSectionDialog, addShortcut, removeShortcut,
    setTemplateMenu, size, syncInfo, templateMenu, togglePinSection,
    useSplitPane, editor, query, setQuery, searchRef, setPage
  } = app

  return (
    <div className="app-shell">
      {app.screenLock !== "none" && (
        <ScreenLock mode={app.screenLock}
          onShow={() => app.setScreenLock("none")}
          onUnlockPin={app.unlockPin} />
      )}
      {drawer && (
        <div className="backdrop" onClick={() => setDrawer(false)} />
      )}

      {/* Верхняя полоса неподвижна, как в Google Keep: логотип,
          кнопка шторки и поиск не ездят за панелью. */}
      <header className="app-header">
        <button
          type="button"
          className="mobile-only app-header-menu"
          onClick={() => setDrawer(true)}
          aria-label="Меню"
        >
          <Menu size={20} />
        </button>
        <button
          type="button"
          className="rail-collapse desktop-only"
          title={railMini
            ? "Закрепить панель (Ctrl+\\)"
            : "Открепить панель: будет появляться при наведении (Ctrl+\\)"}
          aria-label={railMini ? "Закрепить панель" : "Открепить панель"}
          aria-expanded={!railMini}
          onClick={() => setRailMini(v => !v)}
        >
          {railMini
            ? <PanelLeftOpen size={17} />
            : <PanelLeftClose size={17} />}
        </button>
        <div className="rail-brand app-header-brand">
          <RavenLogo size={30} />
          <strong>Muninn</strong>
        </div>
        <div className="topbar-search app-header-search">
          <Search size={15} />
          <input
            ref={searchRef}
            value={query}
            spellCheck={false}
            autoComplete="off"
            placeholder="Фильтр списка…"
            onChange={e => {
              if (!isNotesSection) setPage("cards")
              setQuery(e.target.value)
            }}
          />
          {query ? (
            <button onClick={() => setQuery("")} aria-label="Очистить">
              <X size={14} />
            </button>
          ) : (
            <kbd className="desktop-only" title="Нажмите / для фильтра списка">/</kbd>
          )}
        </div>
        <div className="spacer" />
        <button
          type="button"
          className="primary desktop-only"
          onClick={create}
        >
          <Plus size={16} />
          Заметка
        </button>
      </header>

      <div className="app-body">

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
        openConvertFolder={openConvertFolder}
        setSectionDialog={setSectionDialog}
        addShortcut={addShortcut}
        removeShortcut={removeShortcut}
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

      </div>

      <MobileNav app={app} />
      <Overlays app={app} />
      {app.shareDialog}

      {editor && !useSplitPane && (
        <NoteEditor key={editor.id} app={app} note={editor} />
      )}
    </div>
  )
}
