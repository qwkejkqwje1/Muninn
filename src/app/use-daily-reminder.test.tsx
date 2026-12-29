// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
import { useDailyReminder } from "./use-daily-reminder"

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
it("таймер не теряется при повторном эффекте StrictMode и не ставит отметку до показа", () => {
  vi.useFakeTimers()
  localStorage.clear()
  const root = createRoot(document.createElement("div"))
  const show = vi.fn()
  function Probe({ text }: { text: string }) {
    useDailyReminder("2026-12-30", text, show)
    return null
  }
  const render = (text: string) => act(() => root.render(createElement(StrictMode, {}, createElement(Probe, { text }))))
  try {
    render("старое")
    act(() => { vi.advanceTimersByTime(1000) })
    expect(localStorage.length).toBe(0)
    render("новое")
    act(() => { vi.advanceTimersByTime(2500) })
    expect(show).toHaveBeenCalledWith({ text: "новое" })
    expect(localStorage.getItem("muninn.taskReminder.last")).toBe("2026-12-30")
    render("ещё")
    act(() => { vi.advanceTimersByTime(3000) })
    expect(show).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    vi.useRealTimers()
  }
})
