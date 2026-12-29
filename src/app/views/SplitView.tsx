import {
  Search, X, SlidersHorizontal, CheckSquare, LayoutGrid, Folder,
  ListChecks, Plus, ArrowDownWideNarrow, ArrowUpNarrowWide, CalendarDays,
  Command
} from "lucide-react"
import MasonryGrid from "../../components/MasonryGrid"
import NoteRow from "../../components/NoteRow"
import type { SortField } from "../../core/note-display"
import type { WorkspaceModel } from "../use-workspace"
import BulkToolbar from "./BulkToolbar"
import NoteEditor from "./NoteEditor"
import QuickFilters from "./QuickFilters"
import StatusBanners from "./StatusBanners"

// Две панели: список заметок и встроенный редактор или обзор дня.
export default function SplitView({ app }: { app: WorkspaceModel }) {
  const {
    searchRef, query, folder, setQuery, filtersOpen, activeFilterCount,
    setFiltersOpen, selectMode, bulk, setSelectMode, setNotesLayout,
    notesScopeTabs, activeScopeId, setFolder, setPage, busy, quick, setQuick,
    run, addQuick, sortField, setSortField, sortDir, setSortDir,
    listScrollRef, onListScroll, selection, editor, openEditor, error,
    pendingFiles, removePendingFile,
    pendingOffer, conflict, showConflicts, active, openTasks, pinnedCount,
    create, openDaily, setPaletteOpen, go, renderTask
  } = app

  return (
          <div className="split-workspace">
            {/* Колонка 2: список заметок */}
            <section className="notes-pane" aria-label="Список заметок">
              <div className="pane-header">
                <div className="pane-search">
                  <Search size={14} />
                  <input
                    ref={searchRef}
                    value={query}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder={folder ? `В «${folder}»…` : "Поиск…"}
                    onChange={e => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      aria-label="Очистить"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  className={
                    "pane-icon-btn" +
                    (filtersOpen || activeFilterCount > 0 ? " is-active" : "")
                  }
                  title="Сортировка и фильтры"
                  onClick={() => setFiltersOpen(v => !v)}
                >
                  <SlidersHorizontal size={15} />
                </button>

                <button
                  type="button"
                  className={"pane-icon-btn" + (selectMode ? " is-active" : "")}
                  title="Выбрать несколько"
                  onClick={() => {
                    if (selectMode) bulk.clear()
                    setSelectMode(!selectMode)
                  }}
                >
                  <CheckSquare size={15} />
                </button>

                <button
                  type="button"
                  className="pane-icon-btn"
                  title="Переключить на сетку карточек"
                  onClick={() => setNotesLayout("grid")}
                >
                  <LayoutGrid size={15} />
                </button>
              </div>

              <div className="scope-tabs" role="tablist">
                {notesScopeTabs.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    className={activeScopeId === t.id && !folder ? "is-active" : ""}
                    onClick={() => {
                      setFolder("")
                      setPage(t.id)
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {folder && (
                <div className="pane-quick-add">
                  <span className="filter-chip">
                    <Folder size={12} />
                    {folder === "__inbox__" ? "Входящие" : folder}
                    <button type="button" onClick={() => setFolder("")}>
                      <X size={12} />
                    </button>
                  </span>
                </div>
              )}

              <div className="pane-quick-add">
                <input
                  disabled={busy}
                  value={quick}
                  spellCheck={false}
                  placeholder={pendingFiles.length
                    ? "Текст к файлу (Enter — сохранить)…"
                    : "+ Быстрая заметка или задача (Enter)…"}
                  onChange={e => setQuick(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && !e.shiftKey &&
                        (quick.trim() || pendingFiles.length)) {
                      e.preventDefault()
                      run(addQuick("note"))
                    }
                  }}
                />
                {(quick.trim() || pendingFiles.length > 0) && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      title="Сохранить как задачу"
                      onClick={() => run(addQuick("task"))}
                    >
                      <ListChecks size={14} />
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => run(addQuick("note"))}
                    >
                      <Plus size={14} />
                    </button>
                  </>
                )}
              </div>
              {pendingFiles.length > 0 && (
                <div className="pending-files" aria-label="Файлы к заметке">
                  {pendingFiles.map(file => (
                    <div key={file.id} className="pending-folder">
                      <span className="pending-folder-tab" />
                      <span className="pending-folder-body">
                        <Folder size={16} />
                        <span className="pending-folder-name">
                          {file.name}
                          <small>
                            {(file.size / 1024).toFixed(0)} КБ · к заметке
                          </small>
                        </span>
                        <button
                          type="button"
                          aria-label={"Убрать файл " + file.name}
                          onClick={() => removePendingFile(file.id)}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {(filtersOpen || activeFilterCount > 0) && (
                <div className="pane-controls-drawer">
                  <div className="sort-control full">
                    <select
                      className="flex"
                      aria-label="Сортировка"
                      value={sortField}
                      onChange={e => setSortField(e.target.value as SortField)}
                    >
                      <option value="created">По дате создания</option>
                      <option value="updated">По дате изменения</option>
                      <option value="title">По названию</option>
                    </select>
                    <button
                      type="button"
                      title={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                      onClick={() => setSortDir(d => (d === "desc" ? "asc" : "desc"))}
                    >
                      {sortDir === "desc"
                        ? <ArrowDownWideNarrow size={15} />
                        : <ArrowUpNarrowWide size={15} />}
                    </button>
                  </div>
                  <QuickFilters app={app} />
                </div>
              )}

              <BulkToolbar app={app} />

              <div className="notes-scroll" ref={listScrollRef} onScroll={onListScroll}>
                <MasonryGrid
                  single
                  gap={2}
                  estimateHeight={92}
                  cacheScope="rows"
                  itemClassName="notes-row-item"
                  items={selection}
                  getKey={n => n.id}
                  renderItem={n => (
                    <NoteRow
                      note={n}
                      active={editor?.id === n.id}
                      selectMode={selectMode}
                      selected={bulk.selected.has(n.id)}
                      onClick={e => {
                        if (!selectMode) openEditor(n)
                        else if (e.shiftKey)
                          bulk.selectRange(selection.map(x => x.id), n.id)
                        else bulk.toggle(n.id)
                      }}
                    />
                  )}
                />

                {!selection.length && (
                  <p className="muted" style={{ padding: "24px 12px", textAlign: "center" }}>
                    Заметок нет
                  </p>
                )}
              </div>
            </section>

            {/* Колонка 3: встроенный живой редактор или обзор дня */}
            <section className="editor-pane">
              {(error || pendingOffer > 0 || (conflict && !showConflicts)) && (
                <div style={{ padding: "12px 20px 0" }}><StatusBanners app={app} /></div>
              )}

              {editor ? (
                <NoteEditor key={editor.id} app={app} note={editor} inline />
              ) : (
                <div className="overview-canvas">
                  <div className="overview-head">
                    <h2>
                      {new Date().toLocaleDateString("ru-RU", {
                        weekday: "long",
                        day: "numeric",
                        month: "long"
                      })}
                    </h2>
                    <p className="muted">
                      Заметок: {active.length} · Открытых задач: {openTasks.length}
                      {pinnedCount > 0 ? ` · Закреплено: ${pinnedCount}` : ""}
                    </p>
                  </div>

                  <div className="overview-actions">
                    <button type="button" className="overview-tile" onClick={create}>
                      <Plus size={18} className="accent" />
                      <strong>Новая заметка</strong>
                      <small>Открыть чистый лист</small>
                    </button>
                    <button type="button" className="overview-tile" onClick={() => openDaily()}>
                      <CalendarDays size={18} className="accent" />
                      <strong>Заметка дня</strong>
                      <small>Дневник на сегодня</small>
                    </button>
                    <button
                      type="button"
                      className="overview-tile"
                      onClick={() => setPaletteOpen(true)}
                    >
                      <Command size={18} className="accent" />
                      <strong>Командная палитра</strong>
                      <small>Быстрый поиск Ctrl+K</small>
                    </button>
                    <button
                      type="button"
                      className="overview-tile"
                      onClick={() => go("tasks")}
                    >
                      <ListChecks size={18} className="accent" />
                      <strong>Менеджер задач</strong>
                      <small>Список, Kanban, Календарь</small>
                    </button>
                  </div>

                  {openTasks.length > 0 && (
                    <section className="panel">
                      <div className="row" style={{ marginBottom: 8 }}>
                        <h3 style={{ margin: 0 }}>Ближайшие задачи</h3>
                        <div className="spacer" />
                        <button onClick={() => go("tasks")}>Все задачи →</button>
                      </div>
                      {openTasks.slice(0, 7).map(renderTask)}
                    </section>
                  )}
                </div>
              )}
            </section>
          </div>
  )
}
