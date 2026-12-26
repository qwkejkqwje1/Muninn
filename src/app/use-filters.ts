import { useState, useEffect, useMemo } from "react"
import type { Note } from "../core/models"
import {
  parseSearchQuery, isInboxNote, noteMatchesSection, noteMatchesQuery
} from "../core/navigation"
import {
  type SortField, type SortDir, type ViewMode, noteTaskProgress, sortNotes
} from "../core/note-display"
import { isTemplate, TEMPLATES_FOLDER } from "../core/templates"
import { useVaultStore } from "./sync/use-vault-store"
import { useNavigation } from "./use-navigation"
import { usePreferences } from "./use-preferences"

// Сортировка, фильтры и то, что в итоге видно в списке.
type Deps =
  Pick<ReturnType<typeof useNavigation>,
    "deferredQuery" | "page" | "folder"> &
  Pick<ReturnType<typeof useVaultStore>,
    "vault"> &
  Pick<ReturnType<typeof usePreferences>,
    "showTemplates">

export function useFilters({
  deferredQuery, vault, page, showTemplates, folder
}: Deps) {
  const [sortField, setSortField] = useState<SortField>(() => {
    const v = localStorage.getItem("muninn.sortField")
    return v === "created" || v === "updated" || v === "title"
      ? v
      : "created"
  })
  const [sortDir, setSortDir] = useState<SortDir>(() => {
    const v = localStorage.getItem("muninn.sortDir")
    return v === "asc" || v === "desc" ? v : "desc"
  })
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const v = localStorage.getItem("muninn.viewMode")
    return v === "grid" || v === "list" || v === "table" ? v : "grid"
  })

  const [colorFilter, setColorFilter] = useState<Note["color"] | "">("")
  const [onlyWithImages, setOnlyWithImages] = useState(false)
  const [onlyWithTasks, setOnlyWithTasks] = useState(false)
  const [onlyWithLinks, setOnlyWithLinks] = useState(false)
  const [onlyRecent7d, setOnlyRecent7d] = useState(false)
  const [onlyUntagged, setOnlyUntagged] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)

  const activeFilterCount =
    (colorFilter ? 1 : 0) +
    (onlyWithImages ? 1 : 0) +
    (onlyWithTasks ? 1 : 0) +
    (onlyWithLinks ? 1 : 0) +
    (onlyRecent7d ? 1 : 0) +
    (onlyUntagged ? 1 : 0)

  useEffect(() => {
    localStorage.setItem("muninn.sortField", sortField)
  }, [sortField])

  useEffect(() => {
    localStorage.setItem("muninn.sortDir", sortDir)
  }, [sortDir])

  useEffect(() => {
    localStorage.setItem("muninn.viewMode", viewMode)
  }, [viewMode])

  const parsedQuery = useMemo(
    () => parseSearchQuery(deferredQuery),
    [deferredQuery]
  )

  const selection = useMemo(() => {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000
    const filtered = vault.notes.filter(n => {
      if (page === "trash") {
        if (!n.deleted) return false
      } else if (page === "archive") {
        if (!n.archived || n.deleted) return false
      } else if (n.deleted || n.archived) {
        return false
      }

      if (page === "favorites" && !n.pinned) {
        return false
      }

      if (
        (page === "links" || onlyWithLinks) &&
        !/https?:\/\/\S+/i.test(n.body)
      ) {
        return false
      }

      // Шаблоны по умолчанию не шумят в списках и поиске, но в
      // своей папке и в архиве/корзине видны всегда.
      if (
        !showTemplates &&
        isTemplate(n) &&
        folder !== TEMPLATES_FOLDER &&
        page !== "archive" &&
        page !== "trash"
      ) {
        return false
      }

      if (folder === "__inbox__") {
        if (!isInboxNote(n)) return false
      } else if (folder && !noteMatchesSection(n, folder)) {
        return false
      }

      if (colorFilter && n.color !== colorFilter) {
        return false
      }

      if (onlyWithImages && !n.images.length) {
        return false
      }

      if (onlyWithTasks && !noteTaskProgress(n).total) {
        return false
      }

      if (onlyRecent7d && n.created < sevenDaysAgo) {
        return false
      }

      if (onlyUntagged && !isInboxNote(n)) {
        return false
      }

      return noteMatchesQuery(n, parsedQuery)
    })

    return sortNotes(filtered, {
      field: page === "feed" ? "created" : sortField,
      dir: sortDir,
      pinnedFirst: page !== "feed"
    })
  }, [
    vault.notes,
    page,
    showTemplates,
    folder,
    colorFilter,
    onlyWithImages,
    onlyWithTasks,
    onlyWithLinks,
    onlyRecent7d,
    onlyUntagged,
    parsedQuery,
    sortField,
    sortDir
  ])

  const links = useMemo(
    () =>
      page === "links"
        ? [...new Map(
            selection.flatMap(n =>
              [...n.body.matchAll(/https?:\/\/[^\s<>()\[\]]+/gi)]
                .map(m => {
                  const url = m[0].replace(/[.,;:!?]+$/, "")
                  return [url, { url, note: n }] as const
                })
            )
          ).values()]
        : [],
    [page, selection]
  )

  return {
    sortField,
    setSortField,
    sortDir,
    setSortDir,
    viewMode,
    setViewMode,
    colorFilter,
    setColorFilter,
    onlyWithImages,
    setOnlyWithImages,
    onlyWithTasks,
    setOnlyWithTasks,
    onlyWithLinks,
    setOnlyWithLinks,
    onlyRecent7d,
    setOnlyRecent7d,
    onlyUntagged,
    setOnlyUntagged,
    filtersOpen,
    setFiltersOpen,
    activeFilterCount,
    selection,
    links
  }
}
