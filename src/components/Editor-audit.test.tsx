// @vitest-environment jsdom
import { createElement, createRef } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { Note } from "../core/models"
import {
  mergeAttachments, restoreVersionDraft, shouldFinishOnEscape
} from "./Editor"
import { FormattingToolbar } from "./editor/FormattingToolbar"
import type { MarkdownEditorHandle } from "./editor/MarkdownEditor"

function note(part: Partial<Note>): Note {
  return {
    id: "n1", title: "", body: "", images: [], tags: [], ...part
  } as Note
}

describe("Escape при открытом холсте/загрузчике", () => {
  it("не закрывает редактор поверх рисунка, закрывает без оверлея", () => {
    expect(shouldFinishOnEscape(false, true)).toBe(false)
    expect(shouldFinishOnEscape(false, false)).toBe(true)
    expect(shouldFinishOnEscape(true, false)).toBe(false)
  })
})

describe("восстановление версии", () => {
  it("возвращает картинки и файлы версии, а не только текст", () => {
    const old = note({
      title: "новая", body: "текст",
      images: [{ id: "i-new", name: "new.png" } as Note["images"][number]],
      files: [{ id: "f-new", name: "new.pdf" } as
        NonNullable<Note["files"]>[number]]
    })
    const version = note({
      title: "старая", body: "старый текст", tags: ["тег"],
      images: [{ id: "i-old", name: "old.png" } as Note["images"][number]],
      files: [{ id: "f-old", name: "old.pdf" } as
        NonNullable<Note["files"]>[number]]
    })
    const restored = restoreVersionDraft(old, version)
    expect(restored.title).toBe("старая")
    expect(restored.body).toBe("старый текст")
    expect(restored.tags).toEqual(["тег"])
    expect(restored.images.map(i => i.id)).toEqual(["i-old"])
    expect(restored.files?.map(f => f.id)).toEqual(["f-old"])
    // Массивы копируются: правка черновика не мутирует версию.
    restored.images.pop()
    expect(version.images).toHaveLength(1)
  })

  it("версия без файлов очищает вложения черновика", () => {
    const old = note({
      files: [{ id: "f1", name: "a.pdf" } as
        NonNullable<Note["files"]>[number]]
    })
    expect(restoreVersionDraft(old, note({})).files).toEqual([])
  })
})

describe("слияние вложений с лимитом", () => {
  it("два быстрых добавления не затирают друг друга", () => {
    const first = mergeAttachments<string>([], ["a", "b"])
    const second = mergeAttachments(first.items, ["c"])
    expect(second.items).toEqual(["a", "b", "c"])
    expect(second.dropped).toBe(0)
  })

  it("при лимите kept честно короче added: рисунок не считается сохранённым", () => {
    const full = Array.from({ length: 10 }, (_, i) => "i" + i)
    const merged = mergeAttachments(full, ["drawing"])
    expect(merged.kept).toEqual([])
    expect(merged.dropped).toBe(1)
    expect(merged.items).toEqual(full)
  })

  it("частично влезшее добавление видно по dropped", () => {
    const merged = mergeAttachments(
      Array.from({ length: 9 }, (_, i) => "i" + i), ["a", "b"])
    expect(merged.kept).toEqual(["a"])
    expect(merged.dropped).toBe(1)
    expect(merged.items).toHaveLength(10)
  })
})

describe("панель форматирования при лимите картинок", () => {
  const handleRef = createRef<MarkdownEditorHandle | null>()

  it("рисование и добавление выключены с подсказкой о лимите", () => {
    const html = renderToStaticMarkup(createElement(FormattingToolbar, {
      handleRef, onDraw: () => {}, onImage: () => {}, imagesFull: true
    }))
    expect(html).toContain("Не более 10 изображений в заметке")
    expect(html.match(/disabled/g)).toHaveLength(2)
  })

  it("без лимита кнопки активны", () => {
    const html = renderToStaticMarkup(createElement(FormattingToolbar, {
      handleRef, onDraw: () => {}, onImage: () => {}
    }))
    expect(html).toContain('title="Нарисовать"')
    expect(html).not.toContain("disabled")
  })
})
