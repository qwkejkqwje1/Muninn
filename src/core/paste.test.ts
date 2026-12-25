// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { imageFiles, installImagePaste } from "./paste"

const png = () => new File([new Uint8Array([1])], "a.png", { type: "image/png" })
const txt = () => new File(["x"], "a.txt", { type: "text/plain" })

function pasteEvent(files: File[]) {
  const event = new Event("paste", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", { value: { files } })
  return event
}

function dropEvent(files: File[]) {
  const event = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", { value: { files, types: ["Files"] } })
  return event
}

let cleanup: (() => void) | null = null
afterEach(() => { cleanup?.(); cleanup = null })

describe("вставка картинок на уровне страницы", () => {
  it("Ctrl+V с картинкой без фокуса в поле: файлы передаются, событие поглощено", () => {
    const onFiles = vi.fn()
    cleanup = installImagePaste(onFiles)
    const event = pasteEvent([png()])
    document.body.dispatchEvent(event)
    expect(onFiles).toHaveBeenCalledTimes(1)
    expect(onFiles.mock.calls[0][0]).toHaveLength(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it("если событие уже принято редактором, второй раз не добавляет", () => {
    const onFiles = vi.fn()
    cleanup = installImagePaste(onFiles)
    const field = document.createElement("div")
    document.body.append(field)
    // редактор принимает вставку первым и вызывает preventDefault
    field.addEventListener("paste", e => e.preventDefault())
    field.dispatchEvent(pasteEvent([png()]))
    expect(onFiles).not.toHaveBeenCalled()
    field.remove()
  })

  it("обычный текст и не-картинки не трогает", () => {
    const onFiles = vi.fn()
    cleanup = installImagePaste(onFiles)
    const event = pasteEvent([txt()])
    document.body.dispatchEvent(event)
    expect(onFiles).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it("перетаскивание картинки на страницу", () => {
    const onFiles = vi.fn()
    cleanup = installImagePaste(onFiles)
    const event = dropEvent([png(), txt()])
    document.body.dispatchEvent(event)
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["a.png"])
  })

  it("внутренний drag карточки с картинкой не создаёт заметку из файла", () => {
    const onFiles = vi.fn()
    cleanup = installImagePaste(onFiles)
    const event = new Event("drop", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "dataTransfer", {
      value: {
        files: [png()],
        types: ["Files", "application/x-muninn-notes"]
      }
    })
    document.body.dispatchEvent(event)
    expect(onFiles).not.toHaveBeenCalled()
  })

  it("dragover с файлами разрешает drop", () => {
    cleanup = installImagePaste(() => {})
    const event = new Event("dragover", { bubbles: true, cancelable: true })
    Object.defineProperty(event, "dataTransfer", { value: { types: ["Files"] } })
    document.body.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })

  it("после снятия обработчика вставка не срабатывает", () => {
    const onFiles = vi.fn()
    installImagePaste(onFiles)()
    document.body.dispatchEvent(pasteEvent([png()]))
    expect(onFiles).not.toHaveBeenCalled()
  })

  it("обработчик, отказавшийся от события, не мешает следующему (заметка открыта)", () => {
    const first = vi.fn(() => false)   // страница: редактор открыт, не берём
    const second = vi.fn()             // редактор
    const stopFirst = installImagePaste(first)
    const stopSecond = installImagePaste(second)
    const event = pasteEvent([png()])
    document.body.dispatchEvent(event)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    stopFirst(); stopSecond()
  })

  it("imageFiles фильтрует по типу", () => {
    expect(imageFiles([png(), txt()] as unknown as FileList)).toHaveLength(1)
    expect(imageFiles(null)).toEqual([])
  })
})
