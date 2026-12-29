// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"

import { newNote } from "../core/models"
import { useNoteActions } from "./use-note-actions"

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

function mount(removedIds: Set<string>) {
  const commit = vi.fn()
  const setError = vi.fn()
  const result = {} as { current: ReturnType<typeof useNoteActions> }
  function Probe() {
    result.current = useNoteActions({
      notesById: new Map(),
      active: [],
      setToast: vi.fn(),
      sessionRef: { current: { vault: { notes: [], folders: [] } } },
      run: vi.fn(),
      change: vi.fn(),
      commit,
      removedIdsRef: { current: removedIds },
      folder: "",
      setFolder: vi.fn(),
      editor: null,
      setError,
      put: vi.fn(),
      busy: false,
      closeEditor: vi.fn(),
      setDrawer: vi.fn(),
      openEditor: vi.fn(),
      vault: { notes: [], folders: [] },
      dailyFormat: "iso"
    } as never)
    return null
  }
  const root = createRoot(document.createElement("div"))
  act(() => root.render(createElement(Probe)))
  return { result, commit, setError, unmount: () => act(() => root.unmount()) }
}

describe("сохранение удалённой навсегда заметки из редактора", () => {
  it("putNow отклоняется: редактор покажет ошибку, а не «Сохранено»", async () => {
    const note = newNote("текст")
    const { result, commit, setError, unmount } =
      mount(new Set([note.id]))
    await expect(result.current.putNow(note))
      .rejects.toThrow("Заметка удалена навсегда")
    expect(commit).not.toHaveBeenCalled()
    expect(setError).toHaveBeenCalledWith(
      "Заметка удалена навсегда: эта правка не сохранена.")
    unmount()
  })

  it("renameNow отклоняется так же", async () => {
    const note = newNote("текст")
    const { result, commit, unmount } = mount(new Set([note.id]))
    await expect(result.current.renameNow(note, []))
      .rejects.toThrow("Заметка удалена навсегда")
    expect(commit).not.toHaveBeenCalled()
    unmount()
  })
})
