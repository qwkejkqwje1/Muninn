import { useState, useEffect, useRef, useCallback } from "react"
import type { Note } from "../core/models"
import {
  scrollKey, openTab as openTabLogic, closeTab as closeTabLogic, pruneTabs
} from "../core/tabs"
import { useLayout } from "./use-layout"
import { useNavigation } from "./use-navigation"
import { useNotesIndex } from "./use-notes-index"

// Открытая заметка: вкладки, «Назад», история переходов и позиция
// прокрутки списка, на которую из неё возвращаются.
type Deps =
  Pick<ReturnType<typeof useNavigation>,
    "pageRef" | "folderRef"> &
  Pick<ReturnType<typeof useLayout>,
    "isDesktop"> &
  Pick<ReturnType<typeof useNotesIndex>,
    "notesByIdRef" | "notesById">

export function useEditorTabs({
  pageRef, folderRef, isDesktop, notesByIdRef, notesById
}: Deps) {
  const [editor, setEditor] = useState<Note | null>(null)
  // Вкладки открытых заметок (десктоп): id в localStorage, активная —
  // та, что в редакторе. После перезагрузки вкладки на месте, заметка
  // открывается кликом по вкладке.
  const [openTabIds, setOpenTabIds] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.openTabs") || "[]")
      return Array.isArray(raw)
        ? raw.filter(x => typeof x === "string").slice(-20)
        : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    localStorage.setItem("muninn.openTabs", JSON.stringify(openTabIds))
  }, [openTabIds])
  const editorRef = useRef<Note | null>(null)
  editorRef.current = editor

  // Позиция прокрутки списка по разделам: возврат из заметки — на то
  // же место, а не в начало.
  const [tabTitles, setTabTitles] = useState<Record<string, string>>({})
  const tabDrafts = useRef(new Map<string, Note>())
  const scrollPositions = useRef(new Map<string, number>())
  const listScrollEl = useRef<HTMLElement | null>(null)
  function saveListScroll() {
    if (listScrollEl.current) {
      const key = scrollKey(pageRef.current, folderRef.current)
      scrollPositions.current.set(key, listScrollEl.current.scrollTop)
    }
  }
  // Виртуализация держит полную высоту списка спейсерами по кэшу
  // измеренных высот (MasonryGrid), поэтому сохранённый scrollTop
  // применим сразу, без догрузки карточек кнопкой.
  function restoreListScroll(page: string = pageRef.current, folder: string = folderRef.current) {
    const key = scrollKey(page, folder)
    const top = scrollPositions.current.get(key)
    if (top == null) return
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (listScrollEl.current) listScrollEl.current.scrollTop = top
    }))
  }
  const listScrollRef = useCallback((el: HTMLElement | null) => {
    listScrollEl.current = el
  }, [])
  const onListScroll = useCallback(() => {
    if (listScrollEl.current) {
      const key = scrollKey(pageRef.current, folderRef.current)
      scrollPositions.current.set(key, listScrollEl.current.scrollTop)
    }
  }, [pageRef, folderRef])

  const [recentIds, setRecentIds] = useState<string[]>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem("muninn.recentNotes") || "[]")
      return Array.isArray(raw) ? raw.filter(x => typeof x === "string").slice(0, 12) : []
    } catch {
      return []
    }
  })

  const [navHistory, setNavHistory] = useState<{ ids: string[]; index: number }>({
    ids: [],
    index: -1
  })

  useEffect(() => {
    localStorage.setItem("muninn.recentNotes", JSON.stringify(recentIds))
  }, [recentIds])

  // Единая точка открытия редактора: вкладка на десктопе, запись в
  // истории браузера (Android «Назад» закрывает заметку, а не
  // приложение) и сохранение позиции списка.
  function openEditor(note: Note, pushHistory = true) {
    saveListScroll()
    tabDrafts.current.set(note.id, note)
    setEditor(note)
    if (isDesktop) {
      setOpenTabIds(prev => openTabLogic(prev, note.id))
    }
    if (pushHistory) {
      const state = history.state as { muninnNote?: string } | null
      if (state?.muninnNote !== note.id) {
        history.pushState({ muninnNote: note.id }, "", location.hash)
      }
    }
  }

  function closeEditor() {
    const current = editorRef.current
    if (isDesktop && current && openTabIds.includes(current.id)) {
      const next = closeTabLogic(openTabIds, current.id, current.id)
      setOpenTabIds(next.ids)
      const neighbor = next.activeId
        ? notesByIdRef.current.get(next.activeId)
          ?? tabDrafts.current.get(next.activeId)
        : null
      if (neighbor) {
        setEditor(neighbor)
        history.replaceState(
          { muninnNote: neighbor.id }, "", location.hash)
        return
      }
    }
    setEditor(null)
    // Текущую запись истории делаем обычной записью раздела: Back
    // после закрытия крестиком не откроет заметку снова.
    history.replaceState(null, "", location.hash)
    restoreListScroll()
  }

  function closeTabById(id: string) {
    const current = editorRef.current
    const next = closeTabLogic(openTabIds, current?.id ?? null, id)
    setOpenTabIds(next.ids)
    if (current?.id !== id) return
    const neighbor = next.activeId
      ? notesByIdRef.current.get(next.activeId)
        ?? tabDrafts.current.get(next.activeId)
      : null
    if (neighbor) {
      setEditor(neighbor)
      history.replaceState({ muninnNote: neighbor.id }, "", location.hash)
    } else {
      setEditor(null)
      history.replaceState(null, "", location.hash)
      restoreListScroll()
    }
  }

  function openNote(note: Note, recordHistory = true) {
    openEditor(note)
    setRecentIds(prev => [note.id, ...prev.filter(id => id !== note.id)].slice(0, 12))
    if (recordHistory) {
      setNavHistory(prev => {
        if (prev.ids[prev.index] === note.id) return prev
        const nextIds = [...prev.ids.slice(0, prev.index + 1), note.id].slice(-40)
        return { ids: nextIds, index: nextIds.length - 1 }
      })
    }
  }

  function goBack() {
    if (navHistory.index <= 0) return
    const nextIdx = navHistory.index - 1
    const target = notesById.get(navHistory.ids[nextIdx])
    if (!target) return
    setNavHistory(prev => ({ ...prev, index: nextIdx }))
    openNote(target, false)
  }

  function goForward() {
    if (navHistory.index < 0 || navHistory.index >= navHistory.ids.length - 1) return
    const nextIdx = navHistory.index + 1
    const target = notesById.get(navHistory.ids[nextIdx])
    if (!target) return
    setNavHistory(prev => ({ ...prev, index: nextIdx }))
    openNote(target, false)
  }

  // Вкладки навсегда удалённых заметок закрываются сами; открытая
  // новая (ещё не сохранённая) заметка вкладку не теряет.
  useEffect(() => {
    setOpenTabIds(prev => {
      const next = pruneTabs(
        prev, new Set(notesById.keys()), editorRef.current?.id)
      return next.length === prev.length ? prev : next
    })
  }, [notesById])

  // Android «Назад»: запись истории заметки ушла — закрываем редактор
  // и возвращаемся в список на то же место. Вперёд — открываем снова.
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const noteId = (e.state as { muninnNote?: string } | null)?.muninnNote
      const current = editorRef.current
      if (noteId && current?.id !== noteId) {
        const target = notesByIdRef.current.get(noteId)
        if (target) {
          saveListScroll()
          setEditor(target)
          return
        }
      }
      if (!noteId && current) {
        setEditor(null)
        restoreListScroll()
      }
    }
    addEventListener("popstate", onPop)
    return () => removeEventListener("popstate", onPop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return {
    editor,
    setEditor,
    editorRef,
    openTabIds,
    tabTitles,
    setTabTitles,
    tabDrafts,
    restoreListScroll,
    listScrollRef,
    onListScroll,
    recentIds,
    navHistory,
    openEditor,
    closeEditor,
    closeTabById,
    openNote,
    goBack,
    goForward
  }
}
