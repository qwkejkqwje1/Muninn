import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"

import SingleTabGate from "./SingleTabGate"

// Аудит 0.6.60, п.3: писать может одна вкладка. Эффекты при SSR не
// запускаются, поэтому проверяем начальное состояние: без locks —
// прежнее поведение (приложение открывается), с locks — ждём гранта.
describe("SingleTabGate", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("без navigator.locks приложение открывается сразу", () => {
    vi.stubGlobal("navigator", {})
    const html = renderToStaticMarkup(
      <SingleTabGate><p>приложение</p></SingleTabGate>)
    expect(html).toContain("приложение")
  })

  it("с navigator.locks до получения лока приложение не монтируется", () => {
    vi.stubGlobal("navigator", { locks: { request: () => new Promise(() => {}) } })
    const html = renderToStaticMarkup(
      <SingleTabGate><p>приложение</p></SingleTabGate>)
    expect(html).not.toContain("приложение")
  })
})
