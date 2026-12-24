import { Plus, FileText, ListChecks, Waypoints, Menu } from "lucide-react"
import type { WorkspaceModel } from "../use-workspace"

// Мобильная навигация.
export default function MobileNav({ app }: { app: WorkspaceModel }) {
  const {
    create, isNotesSection, go, page, setDrawer
  } = app

  return (
    <>
      {/* ── Мобильная навигация ── */}
      <button
        className="fab-new"
        onClick={create}
        aria-label="Новая заметка"
        title="Новая заметка"
      >
        <Plus size={22} />
      </button>

      <nav className="bottom-nav" aria-label="Мобильная навигация">
        <button
          className={isNotesSection ? "is-active" : ""}
          onClick={() => go("cards")}
        >
          <FileText size={19} /> Заметки
        </button>
        <button
          className={page === "tasks" ? "is-active" : ""}
          onClick={() => go("tasks")}
        >
          <ListChecks size={19} /> Задачи
        </button>
        <button
          className={page === "graph" ? "is-active" : ""}
          onClick={() => go("graph")}
        >
          <Waypoints size={19} /> Граф
        </button>
        <button onClick={() => setDrawer(true)}>
          <Menu size={19} /> Ещё
        </button>
      </nav>
    </>
  )
}
