// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("./BulkToolbar", () => ({ default: () => null }))
vi.mock("./QuickFilters", () => ({ default: () => null }))
vi.mock("../lazy-views", () => ({ BasesTable: () => null }))
vi.mock("../../components/QuickComposer", () => ({ default: () => null }))
vi.mock("../../components/MasonryGrid", () => ({ default: () => null }))

import NotesPage from "./NotesPage"
import type { WorkspaceModel } from "../use-workspace"

// 1.0.5: {emptyState} внутри JS-тернарника был объектным литералом,
// React падал на пустом списке заметок. Рендер пустого feed и
// обычного вида должен показывать пустой экран, а не падать.
describe("NotesPage пустой список", () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
  })

  function app(page: string) {
    return {
      isNotesSection: true, folder: "", setFolder: vi.fn(), page,
      links: [], selection: [], sortField: "created",
      setSortField: vi.fn(), sortDir: "desc", setSortDir: vi.fn(),
      isDesktop: false, notesLayout: "grid", setNotesLayout: vi.fn(),
      setPage: vi.fn(), filtersOpen: false, activeFilterCount: 0,
      setFiltersOpen: vi.fn(), selectMode: false,
      bulk: { clear: vi.fn() }, setSelectMode: vi.fn(),
      notesScopeTabs: [], activeScopeId: "cards", query: "",
      setQuery: vi.fn(), activeFolder: "", vault: { folders: [] },
      run: vi.fn(), put: vi.fn(), create: vi.fn(),
      openEditor: vi.fn(), renderCard: () => null, viewMode: "grid",
      setViewMode: vi.fn(), setCalendarOpen: vi.fn()
    } as unknown as WorkspaceModel
  }

  it.each(["feed", "cards"])("пустой %s показывает empty-state", page => {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(<NotesPage app={app(page)} />))
    expect(host.querySelector(".empty-state")).not.toBeNull()
    expect(host.textContent).toContain("Заметок пока нет")
  })
})
