import { describe, expect, it } from "vitest"
import { mergeMeta } from "./merge-meta"

describe("слияние настроек хранилища", () => {
  it("значки с другого устройства не затираются", () => {
    const was = { sectionPrefs: { icons: { кино: "film" } } }
    const merged = mergeMeta(was,
      { sectionPrefs: { icons: { кино: "film", вело: "bike" } } },
      { sectionPrefs: { icons: { кино: "star" } } })
    expect(merged.sectionPrefs!.icons).toEqual({ кино: "star", вело: "bike" })
    expect(mergeMeta({ searches: ["a"] }, { searches: ["a"] }, {}).searches)
      .toBeUndefined()
  })
  it("сортировка разделов переживает слияние", () => {
    const merged = mergeMeta(
      { sectionPrefs: { icons: {}, sort: "alpha" as const } },
      { sectionPrefs: { icons: {}, sort: "alpha" as const } },
      { sectionPrefs: { icons: {}, sort: "count" as const } })
    expect(merged.sectionPrefs!.sort).toBe("count")
  })
})
