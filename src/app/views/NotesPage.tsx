import {
  ChevronRight, ArrowDownWideNarrow, ArrowUpNarrowWide, Columns2,
  LayoutGrid, SlidersHorizontal, CheckSquare, Folder, X, Search, Link2,
  Table2, CalendarDays
} from "lucide-react"
import MasonryGrid from "../../components/MasonryGrid"
import QuickComposer from "../../components/QuickComposer"
import { noteTitle } from "../../core/models"
import type { SortField } from "../../core/note-display"
import type { WorkspaceModel } from "../use-workspace"
import BulkToolbar from "./BulkToolbar"
import QuickFilters from "./QuickFilters"
import { BasesTable } from "../lazy-views"

// Сетка, лента и ссылки: заголовок, фильтры и сам список.
export default function NotesPage({ app }: { app: WorkspaceModel }) {
  const {
    isNotesSection, folder, setFolder, page, links, selection, sortField,
    setSortField, sortDir, setSortDir, isDesktop, notesLayout,
    setNotesLayout, setPage, filtersOpen, activeFilterCount, setFiltersOpen,
    selectMode, bulk, setSelectMode, notesScopeTabs, activeScopeId, query,
    setQuery, activeFolder, vault, run, put, create, openEditor, renderCard,
    viewMode, setViewMode, setCalendarOpen
  } = app

  // Пустой список объясняет причину и даёт следующее действие (0.10).
  const emptyState = query.trim() ? (
    <div className="empty-state">
      <p>По запросу «{query.trim()}» ничего не нашлось.</p>
      <button type="button" onClick={() => setQuery("")}>
        Сбросить поиск
      </button>
    </div>
  ) : page === "trash" ? (
    <div className="empty-state">
      <p>Корзина пуста. Удалённые заметки сначала попадают сюда.</p>
    </div>
  ) : page === "archive" ? (
    <div className="empty-state">
      <p>В архиве пока ничего нет.</p>
    </div>
  ) : page === "favorites" ? (
    <div className="empty-state">
      <p>Избранных заметок пока нет. Отметьте заметку звездой на карточке.</p>
    </div>
  ) : folder ? (
    <div className="empty-state">
      <p>В этом разделе пока пусто.</p>
      <button type="button" className="primary" onClick={create}>
        Новая заметка
      </button>
    </div>
  ) : (
    <div className="empty-state">
      <p>Заметок пока нет. Начните с первой — она зашифруется на этом устройстве.</p>
      <button type="button" className="primary" onClick={create}>
        Новая заметка
      </button>
    </div>
  )

  return (
    <>
              {isNotesSection && (
                <>
                  <div className="page-head">
                    <div className="page-head-title">
                      {folder && folder !== "__inbox__" && folder.includes("/") ? (
                        <nav className="breadcrumbs" aria-label="Путь раздела">
                          <button type="button" onClick={() => setFolder("")}>
                            Заметки
                          </button>
                          {folder.split("/").map((part, i, arr) => {
                            const target = arr.slice(0, i + 1).join("/")
                            const isLast = i === arr.length - 1
                            return (
                              <span key={target} className="breadcrumb-seg">
                                <ChevronRight size={14} className="muted" />
                                {isLast ? (
                                  <strong>{part}</strong>
                                ) : (
                                  <button type="button" onClick={() => setFolder(target)}>
                                    {part}
                                  </button>
                                )}
                              </span>
                            )
                          })}
                        </nav>
                      ) : (
                        <h1>
                          {folder === "__inbox__"
                            ? "Входящие"
                            : folder ||
                              (page === "archive"
                                ? "Архив"
                                : page === "trash"
                                  ? "Корзина"
                                  : page === "favorites"
                                    ? "Избранное"
                                    : "Заметки")}
                        </h1>
                      )}
                      <span className="page-count">
                        {page === "links" ? links.length : selection.length}
                      </span>
                    </div>

                    <div className="page-head-controls">
                      {page !== "links" && (
                        <>
                          <div className="sort-control">
                            <select
                              aria-label="Поле сортировки"
                              value={page === "feed" ? "created" : sortField}
                              disabled={page === "feed"}
                              onChange={e => setSortField(e.target.value as SortField)}
                            >
                              <option value="created">По созданию</option>
                              <option value="updated">По изменению</option>
                              <option value="title">По названию</option>
                            </select>
                            <button
                              type="button"
                              aria-label={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                              title={sortDir === "desc" ? "Сначала новые" : "Сначала старые"}
                              onClick={() =>
                                setSortDir(d => (d === "desc" ? "asc" : "desc"))
                              }
                            >
                              {sortDir === "desc"
                                ? <ArrowDownWideNarrow size={15} />
                                : <ArrowUpNarrowWide size={15} />}
                            </button>
                          </div>

                          {isDesktop && (
                            <div className="view-toggle" role="group" aria-label="Вид">
                              <button
                                type="button"
                                className={notesLayout === "split" ? "is-active" : ""}
                                aria-label="Две панели (список + редактор)"
                                title="Две панели (список + редактор)"
                                onClick={() => {
                                  setNotesLayout("split")
                                  if (page === "feed") setPage("cards")
                                }}
                              >
                                <Columns2 size={15} />
                              </button>
                              <button
                                type="button"
                                className={
                                  notesLayout === "grid" && page !== "feed"
                                    ? "is-active"
                                    : ""
                                }
                                aria-label="Сетка карточек"
                                title="Сетка карточек"
                                onClick={() => {
                                  setNotesLayout("grid")
                                  if (page === "feed") setPage("cards")
                                }}
                              >
                                <LayoutGrid size={15} />
                              </button>
                            </div>
                          )}

                          <div className="view-toggle" role="group" aria-label="Таблица и календарь">
                            <button
                              type="button"
                              className={viewMode === "table" ? "is-active" : ""}
                              aria-label="Таблица по свойствам (Bases)" title="Таблица по свойствам (Bases)"
                              onClick={() =>
                                setViewMode(viewMode === "table" ? "grid" : "table")}
                            >
                              <Table2 size={15} />
                            </button>
                            <button
                              type="button"
                              aria-label="Календарь заметок" title="Календарь заметок"
                              onClick={() => setCalendarOpen(true)}
                            >
                              <CalendarDays size={15} />
                            </button>
                          </div>

                          <button
                            type="button"
                            className={
                              "select-toggle" +
                              (filtersOpen || activeFilterCount > 0 ? " is-active" : "")
                            }
                            onClick={() => setFiltersOpen(v => !v)}
                          >
                            <SlidersHorizontal size={14} />
                            Фильтры
                            {activeFilterCount > 0 && (
                              <span className="filter-count-dot">{activeFilterCount}</span>
                            )}
                          </button>

                          <button
                            type="button"
                            className={"select-toggle" + (selectMode ? " is-active" : "")}
                            onClick={() => {
                              if (selectMode) bulk.clear()
                              setSelectMode(!selectMode)
                            }}
                          >
                            <CheckSquare size={14} />
                            {selectMode ? "Готово" : "Выбрать"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div
                    className="scope-tabs"
                    style={{ padding: "0 0 10px", marginBottom: 14 }}
                  >
                    {notesScopeTabs.map(t => (
                      <button
                        key={t.id}
                        type="button"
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

                  {(folder || query.trim()) && (
                    <div className="active-filters">
                      {folder && (
                        <span className="filter-chip">
                          <Folder size={12} /> {folder}
                          <button type="button" onClick={() => setFolder("")}>
                            <X size={12} />
                          </button>
                        </span>
                      )}
                      {query.trim() && (
                        <span className="filter-chip">
                          <Search size={12} /> {query.trim()}
                          <button type="button" onClick={() => setQuery("")}>
                            <X size={12} />
                          </button>
                        </span>
                      )}
                    </div>
                  )}

                  {page !== "links" && <QuickFilters app={app} />}
                  <BulkToolbar app={app} />

                  {page !== "links" && page !== "trash" && page !== "archive" && (
                    <QuickComposer
                      defaultFolder={activeFolder}
                      defaultTag={
                        folder &&
                        folder !== "__inbox__" &&
                        !vault.folders.some(f => f.path === folder)
                          ? folder
                          : undefined
                      }
                      onSave={note => run(put(note))}
                      onOpenFullEditor={create}
                    />
                  )}

                  {page === "links" ? (
                    <section className="panel">
                      {links.map(({ url, note }) => (
                        <div className="link-row" key={url}>
                          <Link2 size={15} className="muted" />
                          <div className="link-main">
                            <a href={url} target="_blank" rel="noopener noreferrer">
                              {(() => {
                                try {
                                  return new URL(url).hostname
                                } catch {
                                  return url
                                }
                              })()}
                            </a>
                            <small>{url}</small>
                          </div>
                          <button onClick={() => openEditor(note)}>
                            {noteTitle(note)}
                          </button>
                        </div>
                      ))}
                      {!links.length && (
                        <p className="muted">Ссылок пока нет.</p>
                      )}
                    </section>
                  ) : viewMode === "table" ? (
                    <BasesTable notes={selection} open={openEditor} saveNote={note => run(put(note))} />
                  ) : page === "feed" ? (
                    selection.length ? (
                      <MasonryGrid
                        single
                        gap={12}
                        estimateHeight={360}
                        cacheScope="feed"
                        className="feed"
                        itemClassName="feed-item"
                        items={selection}
                        getKey={n => n.id}
                        renderItem={renderCard}
                      />
                    ) : (
                      {emptyState}
                    )
                  ) : (
                    <>
                      {(() => {
                        const splitPinned =
                          activeScopeId === "cards" &&
                          selection.some(n => n.pinned) &&
                          selection.some(n => !n.pinned)

                        if (splitPinned) {
                          const pinnedList = selection.filter(n => n.pinned)
                          const otherList = selection.filter(n => !n.pinned)
                          return (
                            <>
                              <div className="keep-section-label">Закреплённые</div>
                              <MasonryGrid
                                items={pinnedList}
                                getKey={n => n.id}
                                renderItem={renderCard}
                                cacheScope={viewMode}
                              />
                              <div className="keep-section-label">Другие заметки</div>
                              <MasonryGrid
                                items={otherList}
                                getKey={n => n.id}
                                renderItem={renderCard}
                                cacheScope={viewMode}
                              />
                            </>
                          )
                        }

                        return selection.length ? (
                          <MasonryGrid
                            items={selection}
                            getKey={n => n.id}
                            renderItem={renderCard}
                            cacheScope={viewMode}
                          />
                        ) : (
                          {emptyState}
                        )
                      })()}
                    </>
                  )}
                </>
              )}
    </>
  )
}
