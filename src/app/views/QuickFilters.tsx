import { Link2, Image as ImageIcon, ListChecks, Clock } from "lucide-react"
import type { WorkspaceModel } from "../use-workspace"

// Быстрые фильтры списка: цвет, ссылки, фото, задачи, давность.
export default function QuickFilters({ app }: { app: WorkspaceModel }) {
  const {
    filtersOpen, activeFilterCount, colorFilter, setColorFilter,
    onlyWithLinks, setOnlyWithLinks, onlyWithImages, setOnlyWithImages,
    onlyWithTasks, setOnlyWithTasks, onlyRecent7d, setOnlyRecent7d,
    onlyUntagged, setOnlyUntagged
  } = app

  const quickFiltersPanel =
    filtersOpen || activeFilterCount > 0 ? (
      <div className="quick-filters-bar">
        <div className="color-filter-dots" role="group" aria-label="Фильтр по цвету">
          <button
            type="button"
            className={"filter-pill" + (!colorFilter ? " active" : "")}
            onClick={() => setColorFilter("")}
          >
            Все
          </button>
          {(
            [
              ["amber", "Янтарный"],
              ["green", "Зелёный"],
              ["blue", "Синий"],
              ["violet", "Фиолетовый"],
              ["rose", "Розовый"]
            ] as const
          ).map(([c, label]) => (
            <button
              key={c}
              type="button"
              title={label}
              aria-label={label}
              className={"color-dot-btn dot-" + c + (colorFilter === c ? " active" : "")}
              onClick={() => setColorFilter(cur => (cur === c ? "" : c))}
            />
          ))}
        </div>
        <button
          type="button"
          className={"filter-pill" + (onlyWithLinks ? " active" : "")}
          onClick={() => setOnlyWithLinks(v => !v)}
        >
          <Link2 size={12} /> Ссылки
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyWithImages ? " active" : "")}
          onClick={() => setOnlyWithImages(v => !v)}
        >
          <ImageIcon size={12} /> Фото
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyWithTasks ? " active" : "")}
          onClick={() => setOnlyWithTasks(v => !v)}
        >
          <ListChecks size={12} /> Задачи
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyRecent7d ? " active" : "")}
          onClick={() => setOnlyRecent7d(v => !v)}
        >
          <Clock size={12} /> 7 дней
        </button>
        <button
          type="button"
          className={"filter-pill" + (onlyUntagged ? " active" : "")}
          onClick={() => setOnlyUntagged(v => !v)}
        >
          Без раздела
        </button>
        {activeFilterCount > 0 && (
          <button
            type="button"
            className="muted"
            onClick={() => {
              setColorFilter("")
              setOnlyWithImages(false)
              setOnlyWithTasks(false)
              setOnlyWithLinks(false)
              setOnlyRecent7d(false)
              setOnlyUntagged(false)
            }}
          >
            Сбросить
          </button>
        )}
      </div>
    ) : null

  return quickFiltersPanel
}
