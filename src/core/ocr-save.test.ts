import { expect, it } from "vitest"
import { newNote } from "./models"
import { notePayloadHash } from "./vault-v2"

it("распознанный текст входит в сохраняемые данные заметки", async () => {
  const note = newNote("x")
  const image = { id: crypto.randomUUID(), name: "a.png", type: "image/png" as const, data: "AQID" }
  const before = await notePayloadHash({ ...note, images: [image] })
  const after = await notePayloadHash({ ...note, images: [{ ...image, ocr: "чек 500" }] })
  expect(after).not.toBe(before)
})

it("поиск находит слово с картинки", async () => {
  const { noteMatchesQuery, parseSearchQuery } = await import("./navigation")
  const note = newNote("x")
  note.images = [{ id: crypto.randomUUID(), name: "a.png", type: "image/png", data: "AQID", ocr: "Кассовый\nчек" }]
  expect(noteMatchesQuery(note, parseSearchQuery("чек"))).toBe(true)
})

it("OCR по умолчанию выключен, включается только явно", async () => {
  const store = new Map<string, string>()
  const original = globalThis.localStorage
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v)
    }
  })
  try {
    const { ocrEnabled, setOcrEnabled } = await import("./ocr")
    expect(ocrEnabled()).toBe(false)
    setOcrEnabled(true)
    expect(ocrEnabled()).toBe(true)
    setOcrEnabled(false)
    expect(ocrEnabled()).toBe(false)
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true, value: original
    })
  }
})
