// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"

import { ConfirmDialogHost, confirmDialog } from "./ConfirmDialog"

// 0.10: свои диалоги вместо нативных. Проверяем очередь и ответы:
// второй запрос не теряется, отмена даёт false, подтверждение — true.
describe("ConfirmDialog", () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
  })

  function mount() {
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(<ConfirmDialogHost />))
    return host
  }

  function button(text: string) {
    const found = [...document.querySelectorAll("button")]
      .find(item => item.textContent === text)
    if (!found) throw new Error("нет кнопки " + text)
    return found
  }

  it("очередь: отмена первого, подтверждение второго", async () => {
    mount()
    let first!: Promise<boolean>
    let second!: Promise<boolean>
    act(() => {
      first = confirmDialog({ message: "Удалить?", danger: true, confirmLabel: "Удалить" })
      second = confirmDialog("Продолжить?")
    })
    expect(document.body.textContent).toContain("Удалить?")
    // Опасный диалог: фокус на отмене, случайный Enter не удаляет.
    expect(document.activeElement?.textContent).toBe("Отмена")
    act(() => button("Отмена").click())
    await expect(first).resolves.toBe(false)
    expect(document.body.textContent).toContain("Продолжить?")
    act(() => button("Продолжить").click())
    await expect(second).resolves.toBe(true)
    expect(document.querySelector("[role='alertdialog']")).toBeNull()
  })

  it("Escape означает отмену", async () => {
    mount()
    let answer!: Promise<boolean>
    act(() => {
      answer = confirmDialog("Точно?")
    })
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))
    })
    await expect(answer).resolves.toBe(false)
  })
})
