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

describe("слияние реестра разделов и ярлыков (1.0.12)", () => {
  it("пустые разделы и ярлыки с двух устройств объединяются", () => {
    const merged = mergeMeta(
      { sectionPrefs: { empty: ["А"], parents: { "кино": "Дом" } } },
      { sectionPrefs: {
          empty: ["А", "Б"],
          parents: { "кино": "Работа" },
          colors: { "игры": "blue" } } },
      { sectionPrefs: {
          empty: ["А", "В"],
          parents: { "кино": "Дом", "вело": "Дом" } } })
    expect(merged.sectionPrefs!.empty).toEqual(["А", "Б", "В"])
    expect(merged.sectionPrefs!.parents).toEqual(
      { "кино": "Работа", "вело": "Дом" })
    expect(merged.sectionPrefs!.colors).toEqual({ "игры": "blue" })
  })

  it("удаление ярлыка и пустого раздела не воскресает", () => {
    const merged = mergeMeta(
      { sectionPrefs: { empty: ["А"], parents: { "кино": "Дом" } } },
      { sectionPrefs: { empty: [], parents: {} } },
      { sectionPrefs: { empty: ["А"], parents: { "кино": "Дом" } } })
    expect(merged.sectionPrefs!.empty).toBeUndefined()
    expect(merged.sectionPrefs!.parents).toBeUndefined()
  })
})
