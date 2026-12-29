// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../core/image-processing", () => ({
  getImageQuality: () => 0.84,
  processImage: async () => ({
    mime: "image/webp",
    blob: new Blob(["x"], { type: "image/webp" }),
    storedBytes: 1
  })
}))
vi.mock("../core/thumbnails", () => ({
  createThumbnailSafe: async () => null
}))

import type { Note } from "../core/models"
import { useQuickCapture } from "./use-quick-capture"

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const png = () =>
  new File([new Uint8Array([1])], "a.png", { type: "image/png" })
const pdf = () =>
  new File(["x"], "a.pdf", { type: "application/pdf" })

function dropEvent(files: File[]) {
  const event = new Event("drop", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", {
    value: { files, types: ["Files"] }
  })
  return event
}

let unmount: (() => void) | null = null
afterEach(() => { unmount?.(); unmount = null })

function mount(busy: boolean) {
  const put = vi.fn(async (_note: Note) => {})
  const setError = vi.fn()
  const result = {} as { current: ReturnType<typeof useQuickCapture> }
  function Probe() {
    result.current = useQuickCapture({
      setPage: vi.fn(),
      folder: "",
      vault: { notes: [], folders: [] },
      put,
      setError,
      busy,
      // Как run в хранилище: ошибка видна, а не глотается.
      run: (action: Promise<void>) => {
        void action.catch(e => setError(String(e)))
      },
      setToast: vi.fn(),
      editor: null
    } as never)
    return null
  }
  const root = createRoot(document.createElement("div"))
  act(() => root.render(createElement(Probe)))
  unmount = () => act(() => root.unmount())
  return { put, setError, result }
}

describe("бросок файлов на главный экран", () => {
  it("картинка+PDF: картинка в заметку, PDF чипом, ничего не теряется", async () => {
    const { put, result } = mount(false)
    await act(async () => {
      document.body.dispatchEvent(dropEvent([png(), pdf()]))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0][0].images).toHaveLength(1)
    expect(result.current.pendingFiles.map(f => f.name)).toEqual(["a.pdf"])
  })

  it("файл во время синхронизации (busy) не игнорируется молча", async () => {
    const { result } = mount(true)
    await act(async () => {
      document.body.dispatchEvent(dropEvent([pdf()]))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(result.current.pendingFiles.map(f => f.name)).toEqual(["a.pdf"])
  })

  it("картинка во время синхронизации (busy) сохраняется через очередь", async () => {
    const { put } = mount(true)
    await act(async () => {
      document.body.dispatchEvent(dropEvent([png()]))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    expect(put).toHaveBeenCalledTimes(1)
    expect(put.mock.calls[0][0].images).toHaveLength(1)
  })
})
