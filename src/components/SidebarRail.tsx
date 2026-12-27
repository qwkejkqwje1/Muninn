import { FolderTree } from "./organization/FolderTree"
import { ListChecks, Archive, Trash2, Settings, Plus, Search, Waypoints, CalendarDays, LayoutTemplate, ChevronDown, FileText,
  PanelLeftClose,
  PanelLeftOpen
} from "lucide-react"
import SectionList from "./SectionList"
import { templateNotes } from "../core/templates"
import { noteTitle } from "../core/models"
import CloudIndicator from "./CloudIndicator"
import { formatBytes } from "../core/storage-usage"
import RavenLogo from "./RavenLogo"
import { useEffect, useRef, useState } from "react"

// Вынесено из App.tsx без изменения поведения. Типы props уточнить.
export function SidebarRail({
  active,
  assignNoteToSection,
  busy,
  cloudStats,
  create,
  createFromTemplate,
  drawer,
  mini,
  toggleMini,
  folderTree,
  moveToFolder,
  dropFolder,
  sectionPrefs,
  setSectionPrefs,
  folder,
  foldersOpen,
  go,
  inboxCount,
  isNotesSection,
  openDaily,
  openTasks,
  page,
  sectionList,
  setDrawer,
  setFolder,
  setFolderDialog,
  setFoldersOpen,
  setPaletteOpen,
  setSettingsTab,
  setTemplateMenu,
  size,
  syncInfo,
  templateMenu,
  togglePinSection,
  vault
}: any) {
  // «Входящие» уже стоят первой строкой «Разделов»; в дереве папок
  // оставляем их, только если внутри есть подпапки.
  // 1.0.8: свёрнутая (откреплённая) панель — как в Google Keep:
  // наведение мыши разворачивает её поверх содержимого, увод мыши
  // сворачивает обратно в полосу значков. Кнопка закрепляет.
  const [hoverOpen, setHoverOpen] = useState(false)
  const hoverTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(hoverTimer.current), [])
  const finePointer = () =>
    window.matchMedia("(hover: hover) and (pointer: fine)").matches
  const scheduleHover = (open: boolean, delay: number) => {
    window.clearTimeout(hoverTimer.current)
    hoverTimer.current = window.setTimeout(() => setHoverOpen(open), delay)
  }

  const visibleFolders = folderTree.filter(
    (node: { path: string; children: unknown[] }) =>
      node.path !== "Входящие" || node.children.length > 0)

  return (
    <aside
      className={"rail" + (drawer ? " is-open" : "") +
        (mini ? " is-mini" : "") +
        (mini && hoverOpen ? " is-hover-open" : "")}
      onMouseEnter={() => { if (mini && finePointer()) scheduleHover(true, 90) }}
      onMouseLeave={() => scheduleHover(false, 160)}
      onFocus={() => { if (mini) scheduleHover(true, 0) }}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          scheduleHover(false, 0)
      }}
    >
        <div className="rail-top">
          <div className="rail-brand">
            <RavenLogo size={30} />
            <strong>Muninn</strong>
          </div>
          <button
            type="button"
            className="rail-collapse"
            title={mini ? "Закрепить панель (Ctrl+\\)" : "Открепить панель: будет появляться при наведении (Ctrl+\\)"}
            aria-label={mini ? "Закрепить панель" : "Открепить панель"}
            aria-expanded={!mini}
            onClick={toggleMini}
          >
            {mini
              ? <PanelLeftOpen size={16} />
              : <PanelLeftClose size={16} />}
          </button>
          <button
            type="button"
            className="rail-new-btn"
            title="Новая заметка"
            aria-label="Новая заметка"
            onClick={create}
          >
            <Plus size={17} />
          </button>
        </div>

        <button
          type="button"
          className="rail-search-btn"
          onClick={() => {
            setDrawer(false)
            setPaletteOpen(true)
          }}
        >
          <span>
            <Search size={14} />
            Быстрый переход…
          </span>
          <kbd>Ctrl K</kbd>
        </button>

        <nav className="rail-nav" aria-label="Основная навигация">
          <button
            className={
              isNotesSection &&
              !folder &&
              page !== "archive" &&
              page !== "trash"
                ? "is-active"
                : ""
            }
            onClick={() => go("cards")}
          >
            <FileText size={16} />
            Заметки
            <span className="rail-count">{active.length}</span>
          </button>
          <button
            className={page === "tasks" ? "is-active" : ""}
            onClick={() => go("tasks")}
          >
            <ListChecks size={16} />
            Задачи
            <span className="rail-count">{openTasks.length}</span>
          </button>
          <button onClick={() => openDaily()}>
            <CalendarDays size={16} />
            Сегодня
          </button>
        </nav>

        {templateMenu && (
          <nav className="template-menu">
            {templateNotes(vault.notes).map((template: any) => (
              <button
                key={template.id}
                onClick={() => createFromTemplate(template)}
              >
                {noteTitle(template)}
              </button>
            ))}
            {!templateNotes(vault.notes).length && (
              <small className="muted">
                Создайте заметку в папке «Шаблоны» ({"{{date}} {{time}} {{title}}"}).
              </small>
            )}
          </nav>
        )}

        {visibleFolders.length > 0 && (
          <div className="rail-folders">
            <div className="rail-section">
              <span>Папки</span>
              <button
                className="rail-add-btn"
                title="Новая папка"
                aria-label="Создать папку"
                disabled={busy}
                onClick={() => setFolderDialog({ mode: "create", node: null })}
              >
                <Plus size={15} />
              </button>
            </div>
            <FolderTree
              nodes={visibleFolders}
              selected={folder || null}
              onSelect={(path: string) => { go("cards"); setFolder(path) }}
              onMoveNotes={moveToFolder}
              onMoveFolder={dropFolder}
              onAction={(mode: string, node: unknown) => setFolderDialog({ mode, node })}
            />
          </div>
        )}

        <div className="rail-section">
          <button
            className="rail-section-toggle"
            onClick={() => setFoldersOpen(!foldersOpen)}
          >
            <span>Разделы</span>
            <ChevronDown
              size={13}
              style={{ transform: foldersOpen ? "" : "rotate(-90deg)" }}
            />
          </button>
          <div className="row" style={{ gap: 2 }}>
            <button
              className="rail-add-btn"
              title="Из шаблона"
              aria-label="Создать из шаблона"
              onClick={() => setTemplateMenu(!templateMenu)}
            >
              <LayoutTemplate size={14} />
            </button>
            <button
              className="rail-add-btn"
              title="Новая папка"
              aria-label="Создать папку"
              disabled={busy}
              onClick={() => setFolderDialog({ mode: "create", node: null })}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>

        {foldersOpen && (
          <SectionList
            sections={sectionList.filter((s: any) => !findNode(folderTree, s.path))}
            inboxCount={inboxCount}
            selected={folder || null}
            onSelect={(path: any) => {
              go("cards")
              setFolder(path)
            }}
            onTogglePin={togglePinSection}
            onDropNote={assignNoteToSection}
            prefs={sectionPrefs}
            onPrefs={setSectionPrefs}
          />
        )}

        <div className="rail-footer">
          <div className="rail-icon-bar" role="navigation" aria-label="Служебные разделы">
            <button
              type="button"
              className={page === "graph" ? "is-active" : ""}
              title="Граф знаний"
              aria-label="Граф знаний"
              onClick={() => go("graph")}
            >
              <Waypoints size={15} />
            </button>
            <button
              type="button"
              className={page === "archive" ? "is-active" : ""}
              title="Архив"
              aria-label="Архив"
              onClick={() => go("archive")}
            >
              <Archive size={15} />
            </button>
            <button
              type="button"
              className={page === "trash" ? "is-active" : ""}
              title="Корзина"
              aria-label="Корзина"
              onClick={() => go("trash")}
            >
              <Trash2 size={15} />
            </button>
            <button
              type="button"
              className={page === "settings" ? "is-active" : ""}
              title="Настройки"
              aria-label="Настройки"
              onClick={() => go("settings")}
            >
              <Settings size={15} />
            </button>
          </div>

          <button
            type="button"
            className="rail-cloud-btn"
            title="Облачное хранилище — открыть настройки данных"
            onClick={() => {
              setSettingsTab("storage")
              go("settings")
            }}
          >
            <div className="rail-cloud-row">
              <span>Облако</span>
              <span>
                {formatBytes(cloudStats?.accountedBytes ?? size)} /{" "}
                {formatBytes(cloudStats?.appBudgetBytes ?? 800_000_000)}
              </span>
            </div>
            <div className="rail-cloud-track">
              <div
                className="rail-cloud-fill"
                style={{
                  width:
                    Math.min(
                      100,
                      Math.max(
                        2,
                        ((cloudStats?.accountedBytes ?? size) /
                          (cloudStats?.appBudgetBytes ?? 800_000_000)) * 100
                      )
                    ) + "%"
                }}
              />
            </div>
          </button>

          <div className="rail-footer-row">
            <CloudIndicator sync={syncInfo} />
          </div>
        </div>
      </aside>
  )
}

function findNode(nodes: any[], path: string): any {
  for (const node of nodes) {
    const hit = node.path === path ? node : findNode(node.children, path)
    if (hit) return hit
  }
  return null
}
