// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import { SidebarRail } from "./SidebarRail"

// 1.0.8: откреплённая панель — шторка как в Google Keep: наведение
// мыши разворачивает поверх содержимого, увод сворачивает обратно.
describe("SidebarRail шторка по наведению", () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
    vi.useRealTimers()
  })

  function mount(mini: boolean) {
    vi.useFakeTimers()
    window.matchMedia = ((query: string) => ({
      matches: true, media: query,
      addEventListener: () => {}, removeEventListener: () => {}
    })) as never
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    const noop = () => {}
    act(() => root!.render(
      <SidebarRail
        active={[]} openTasks={[]} folderTree={[]} sectionList={[]}
        vault={{ notes: [] }} mini={mini} drawer={false}
        toggleMini={noop} create={noop} createFromTemplate={noop}
        assignNoteToSection={noop} moveToFolder={noop} dropFolder={noop}
        go={noop} openDaily={noop} setDrawer={noop} setFolder={noop}
        setFolderDialog={noop} setFoldersOpen={noop} setPaletteOpen={noop}
        setSettingsTab={noop} setTemplateMenu={noop}
        togglePinSection={noop} foldersOpen={false} templateMenu={false}
        size={0} inboxCount={0} page="cards"
      />))
    return host.querySelector("aside")!
  }

  it("mini: наведение разворачивает, увод сворачивает", () => {
    const rail = mount(true)
    expect(rail.className).toContain("is-mini")
    expect(rail.className).not.toContain("is-hover-open")
    act(() => {
      rail.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      vi.advanceTimersByTime(100)
    })
    expect(rail.className).toContain("is-hover-open")
    act(() => {
      rail.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    expect(rail.className).not.toContain("is-hover-open")
  })

  it("закреплённая панель на наведение не реагирует", () => {
    const rail = mount(false)
    act(() => {
      rail.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))
      vi.advanceTimersByTime(200)
    })
    expect(rail.className).not.toContain("is-hover-open")
  })
})
