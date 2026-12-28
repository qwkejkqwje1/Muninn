import { useEffect, useMemo, useRef, useState } from "react"
import type { Vault } from "../core/models"
import { warmSearch, buildSectionList } from "../core/navigation"
import { allFolderPaths, buildFullTree } from "../core/organization/folder-ops"
import { collectTagStatistics } from "../core/organization/tags"

// Производные от хранилища: выборки, дерево папок, разделы, теги.
export function useNotesIndex(vault: Vault) {
  useEffect(() => warmSearch(vault.notes), [vault.notes])

  const active = useMemo(
    () => vault.notes.filter(n => !n.archived && !n.deleted),
    [vault.notes]
  )

  const notesById = useMemo(
    () => new Map(vault.notes.map(n => [n.id, n])),
    [vault.notes]
  )
  const notesByIdRef = useRef(notesById)
  notesByIdRef.current = notesById

  const [pinnedSections, setPinnedSections] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.pinnedSections") || "[]")
      return Array.isArray(raw) ? raw.filter(x => typeof x === "string") : []
    } catch {
      return []
    }
  })

  useEffect(() => {
    localStorage.setItem("muninn.pinnedSections", JSON.stringify(pinnedSections))
  }, [pinnedSections])

  const folders = useMemo(
    () => allFolderPaths({ notes: active, folders: vault.folders }),
    [active, vault.folders]
  )

  const folderTree = useMemo(
    () => buildFullTree({ notes: active, folders: vault.folders }),
    [active, vault.folders]
  )

  const { sections: sectionList, inboxCount } = useMemo(
    () => buildSectionList(active, vault.folders, pinnedSections,
      vault.sectionPrefs?.empty ?? []),
    [active, vault.folders, pinnedSections, vault.sectionPrefs?.empty]
  )

  const tagStats = useMemo(
    () => collectTagStatistics(active),
    [active]
  )

  const allTagNames = useMemo(
    () => tagStats.map(t => t.name),
    [tagStats]
  )

  const pinnedCount = useMemo(
    () => active.reduce((acc, n) => acc + (n.pinned ? 1 : 0), 0),
    [active]
  )

  function togglePinSection(path: string) {
    const key = path.toLowerCase()
    setPinnedSections(prev =>
      prev.some(p => p.toLowerCase() === key)
        ? prev.filter(p => p.toLowerCase() !== key)
        : [path, ...prev]
    )
  }

  return {
    active,
    notesById,
    notesByIdRef,
    folders,
    folderTree,
    sectionList,
    inboxCount,
    allTagNames,
    pinnedCount,
    togglePinSection
  }
}
