import { useEffect, useMemo, useRef, useState } from "react"
import type { Vault } from "../core/models"
import { warmSearch, buildSectionList } from "../core/navigation"
import { allFolderPaths, buildFullTree } from "../core/organization/folder-ops"
import { NoteIndex } from "../core/note-index"
import { usePrivateList } from "./use-private-list"

// Производные от хранилища: выборки, дерево папок, разделы, теги.
export function useNotesIndex(vault: Vault, key: CryptoKey) {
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

  const [pinnedSections, setPinnedSections] = usePrivateList(vault.id, key, "pinnedSections", 3000)
  const [index] = useState(() => new NoteIndex())
  const { allTagNames, layout } = useMemo(() => index.update(active), [index, active])

  const folders = useMemo(
    () => allFolderPaths({ notes: layout, folders: vault.folders }),
    [layout, vault.folders]
  )

  const folderTree = useMemo(
    () => buildFullTree({ notes: layout, folders: vault.folders }),
    [layout, vault.folders]
  )

  const { sections: sectionList, inboxCount } = useMemo(
    () => buildSectionList(layout, vault.folders, pinnedSections,
      vault.sectionPrefs?.empty ?? []),
    [layout, vault.folders, pinnedSections, vault.sectionPrefs?.empty]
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
