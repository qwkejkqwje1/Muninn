// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"

import { getImageQuality, setImageQuality } from "./image-processing"

// 0.10: качество картинок — настройка устройства, умолчание прежнее.
describe("качество картинок", () => {
  beforeEach(() => localStorage.clear())

  it("по умолчанию сбалансированное", () => {
    expect(getImageQuality()).toBe("balanced")
  })

  it("выбор запоминается, мусор в хранилище игнорируется", () => {
    setImageQuality("original")
    expect(getImageQuality()).toBe("original")
    localStorage.setItem("muninn.imageQuality", "ultra")
    expect(getImageQuality()).toBe("balanced")
  })
})
