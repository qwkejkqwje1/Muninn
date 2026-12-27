// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

import ShareDialog from "./ShareDialog"
import { newNote } from "../core/models"

// 1.0.2: простое «Поделиться» — создание ссылки из диалога,
// копирование и отзыв прямо там, ошибка человеческим текстом.
describe("ShareDialog", () => {
  let root: Root | null = null
  let host: HTMLDivElement | null = null

  afterEach(() => {
    act(() => root?.unmount())
    host?.remove()
    root = null
    host = null
    vi.restoreAllMocks()
  })

  function button(text: string) {
    const found = [...document.querySelectorAll("button")]
      .find(item => item.textContent?.includes(text))
    if (!found) throw new Error("нет кнопки " + text)
    return found
  }

  async function flush() {
    await act(async () => { await Promise.resolve() })
  }

  it("создаёт ссылку, копирует и отзывает", async () => {
    const note = { ...newNote("тело"), title: "Привет" }
    const publish = vi.fn(async () => ({
      id: "snap1",
      title: "Привет",
      url: "https://example.test/?public=snap1#key",
      createdAt: 1,
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      skippedImages: 0
    }))
    const revoke = vi.fn(async () => {})
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText }, configurable: true
    })

    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(
      <ShareDialog note={note} onClose={() => {}}
        deps={{ publish, revoke }} />
    ))
    expect(document.body.textContent).toContain("снимок, а не живая заметка")
    expect(document.body.textContent).toContain("любой, у кого есть ссылка")

    act(() => button("Создать ссылку").click())
    await flush()
    expect(publish).toHaveBeenCalledWith(note, expect.objectContaining({
      ttlDays: 30, includeImages: false
    }))
    const link = document.querySelector<HTMLInputElement>(
      "input[aria-label='Ссылка на заметку']")
    expect(link?.value).toBe("https://example.test/?public=snap1#key")

    act(() => button("Скопировать").click())
    await flush()
    expect(writeText).toHaveBeenCalledWith(
      "https://example.test/?public=snap1#key")
    expect(document.body.textContent).toContain("Скопировано")

    act(() => button("Отозвать").click())
    await flush()
    expect(revoke).toHaveBeenCalledWith("snap1")
    expect(document.body.textContent).toContain("Ссылка отозвана")
  })

  it("ошибка публикации показывается человеческим текстом", async () => {
    const note = { ...newNote("тело"), title: "Привет" }
    const publish = vi.fn(async () => {
      throw new Error("Снимок слишком большой. Опубликуйте без картинок.")
    })
    host = document.createElement("div")
    document.body.append(host)
    root = createRoot(host)
    act(() => root!.render(
      <ShareDialog note={note} onClose={() => {}}
        deps={{ publish }} />
    ))
    act(() => button("Создать ссылку").click())
    await flush()
    expect(document.body.textContent)
      .toContain("Снимок слишком большой")
    expect(document.body.textContent).toContain("Создать ссылку")
  })
})
