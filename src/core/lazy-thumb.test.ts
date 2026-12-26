import { describe, expect, it } from "vitest"
import {
  clearThumbCache, getCachedThumb, rememberThumb
} from "./lazy-thumb"
import type { ImageData } from "./models"

const image = (thumbObjectId: string): ImageData => ({
  id: "00000000-0000-4000-8000-000000000001",
  name: "a.webp",
  type: "image/webp",
  thumbObjectId
})

describe("кэш миниатюр", () => {
  it("миниатюра переживает замену объекта картинки", () => {
    clearThumbCache()
    const before = image("00000000-0000-4000-8000-0000000000aa")
    rememberThumb(before.thumbObjectId!, "QUJD")
    // Синхронизация приносит новый объект без thumb — карточка
    // не должна мигать плейсхолдером.
    const afterSync = image(before.thumbObjectId!)
    expect(afterSync.thumb).toBeUndefined()
    expect(getCachedThumb(afterSync)).toBe("QUJD")
  })

  it("кэш ограничен и вытесняет старые", () => {
    clearThumbCache()
    for (let i = 0; i < 600; i++) rememberThumb("id-" + i, "x")
    expect(getCachedThumb(image("id-0"))).toBeUndefined()
    expect(getCachedThumb(image("id-599"))).toBe("x")
    clearThumbCache()
  })
})
