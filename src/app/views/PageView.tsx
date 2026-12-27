import { Menu, Search, X, Plus } from "lucide-react"
import { TasksView, Graph, SettingsView } from "../lazy-views"
import type { WorkspaceModel } from "../use-workspace"
import NotesPage from "./NotesPage"
import StatusBanners from "./StatusBanners"

// Одна панель: сетка, задачи, граф, ссылки, настройки, телефон.
export default function PageView({ app }: { app: WorkspaceModel }) {
  const {
    listScrollRef, onListScroll, setDrawer, searchRef, query, isNotesSection,
    setPage, setQuery, create, page, addQuick, addTaskToNote, busy,
    doneTasks, editTask, inlineTaskDraft, notesById, openNote, openTasks,
    quick, renderTask, rescheduleAllOverdue, run, setEditor,
    setInlineTaskDraft, setQuick, setShowDoneTasks, setShowImportChecklists,
    showImportChecklists, setTaskFilter, setTasksView, showDoneTasks,
    taskFilter, taskGroups, tasks, tasksView, todayStr, toggleTask, vault,
    showTemplates, openEditor, settingsTab, setSettingsTab, theme, setTheme,
    start, setStart, notesLayout, setNotesLayout, editorNumbers,
    setEditorNumbers, editorFont, setEditorFont, dailyFormat, setDailyFormat,
    setShowTemplates, trusted, minutes, setMinutes, lock, setError,
    cloudStats, size, imagesCount, imagesBytes, trashBytes, dataTask,
    makeBackup, verifyVault, makeExport, change, importFolderCount,
    emptyNoteCount, cleanImportFolders, trashEmptyNotes, reportGarbage, collectGarbage,
    cleanupMessage, autoGcEnabled, setAutoGcEnabled, syncInfo, session,
    enableSealedInbox, pullInbox,
    connectWidget, disableWidget, performRekey
  } = app

  return (
          <div className="page-scroll" ref={listScrollRef} onScroll={onListScroll}>
            <header className="topbar">
              <button
                type="button"
                className="mobile-only"
                onClick={() => setDrawer(true)}
                aria-label="Меню"
              >
                <Menu size={20} />
              </button>

              <div className="topbar-search">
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

            <div className={"page-body" + (isNotesSection && page !== "links" && page !== "feed" ? " page-body-wide" : "")}>
              <StatusBanners app={app} />

              {isNotesSection && <NotesPage app={app} />}

              {page === "tasks" && <TasksView
  addQuick={addQuick}
  addTaskToNote={addTaskToNote}
  busy={busy}
  doneTasks={doneTasks}
  editTask={editTask}
  inlineTaskDraft={inlineTaskDraft}
  notesById={notesById}
  openNote={openNote}
  openTasks={openTasks}
  quick={quick}
  renderTask={renderTask}
  rescheduleAllOverdue={rescheduleAllOverdue}
  run={run}
  setEditor={setEditor}
  setInlineTaskDraft={setInlineTaskDraft}
  setQuick={setQuick}
  setShowDoneTasks={setShowDoneTasks}
  setShowImportChecklists={setShowImportChecklists}
  showImportChecklists={showImportChecklists}
  setTaskFilter={setTaskFilter}
  setTasksView={setTasksView}
  showDoneTasks={showDoneTasks}
  taskFilter={taskFilter}
  taskGroups={taskGroups}
  tasks={tasks}
  tasksView={tasksView}
  todayStr={todayStr}
  toggleTask={toggleTask}
/>}

              {page === "graph" && (
                <>
                  <div className="page-head">
                    <div className="page-head-title">
                      <h1>Граф знаний</h1>
                    </div>
                  </div>
                  <section className="panel">
                    <Graph
                      notes={vault.notes}
                      templates={showTemplates}
                      open={id => {
                        const target = notesById.get(id)
                        if (target) openEditor(target)
                      }}
                    />
                  </section>
                </>
              )}

              {page === "settings" && (
                <SettingsView
                  tab={settingsTab}
                  onTab={setSettingsTab}
                  theme={theme}
                  setTheme={setTheme}
                  start={start}
                  setStart={setStart}
                  notesLayout={notesLayout}
                  setNotesLayout={setNotesLayout}
                  editorNumbers={editorNumbers}
                  setEditorNumbers={setEditorNumbers}
                  editorFont={editorFont}
                  setEditorFont={setEditorFont}
                  dailyFormat={dailyFormat}
                  setDailyFormat={setDailyFormat}
                  showTemplates={showTemplates}
                  setShowTemplates={setShowTemplates}
                  trusted={trusted}
                  minutes={minutes}
                  setMinutes={setMinutes}
                  lock={lock}
                  setError={setError}
                  busy={busy}
                  cloudStats={cloudStats}
                  size={size}
                  notes={vault.notes}
                  imagesCount={imagesCount}
                  imagesBytes={imagesBytes}
                  trashBytes={trashBytes}
                  dataTask={dataTask}
                  makeBackup={makeBackup}
                  verifyVault={verifyVault}
                  makeExport={makeExport}
                  onImport={added =>
                    change(v => ({ ...v, notes: [...v.notes, ...added] }))
                  }
                  importFolderCount={importFolderCount}
                  emptyNoteCount={emptyNoteCount}
                  onCleanImportFolders={cleanImportFolders}
                  onTrashEmptyNotes={trashEmptyNotes}
                  reportGarbage={reportGarbage}
                  collectGarbage={collectGarbage}
                  cleanupMessage={cleanupMessage}
                  autoGcEnabled={autoGcEnabled}
                  setAutoGcEnabled={setAutoGcEnabled}
                  syncInfo={syncInfo}
                  revision={session.envelope.revision}
                  kdf={session.envelope.kdf}
                  inboxPublicPem={vault.inboxKey?.publicPem}
                  session={session}
                  onEnableSealedInbox={enableSealedInbox}
                  pullInbox={pullInbox}
                  widgetEnabled={Boolean(vault.widgetKey)}
                  onConnectWidget={connectWidget}
                  onReissueWidget={connectWidget}
                  onDisableWidget={disableWidget}
                  onRekey={performRekey}
                />
              )}
            </div>
          </div>
  )
}
