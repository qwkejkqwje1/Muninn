import { describe, expect, it } from "vitest"
import {
  addSectionToFolder, convertFolderToSection, createSection,
  deleteEmptySection, previewConvertFolder, protectedFolderReason,
  previewRenameSection, removeSectionFromFolder, renameSection,
  restoreConversion, snapshotConversion, snapshotSectionRename,
  type SectionVault
} from "./sections"
import { deleteFolder, moveFolder } from "./folder-ops"

let seq = 0
const note = (
  folder: string, tags: string[] = [], deleted = false
) => ({
  id: "n" + (++seq), folder, tags, deleted, updated: 1
})
const vault = (
  notes: ReturnType<typeof note>[],
  folders: { path: string; color?: "blue" | "rose"; order?: number }[] = [],
  sectionPrefs?: SectionVault["sectionPrefs"]
): SectionVault => ({ notes, folders, sectionPrefs })

describe("превращение папки в раздел", () => {
  it("подпапки становятся вложенными метками, папка исчезает", () => {
    const v = vault(
      [note("Игры"), note("Игры/Сейвы", ["любимое"]), note("Дом")],
      [{ path: "Игры" }, { path: "Игры/Сейвы" }])
    const next = convertFolderToSection(v, "Игры", undefined, 999)
    expect(next.notes[0]).toMatchObject(
      { folder: "Входящие", tags: ["Игры"], updated: 999 })
    expect(next.notes[1].tags).toEqual(["любимое", "Игры/Сейвы"])
    expect(next.notes[1].folder).toBe("Входящие")
    expect(next.notes[2].folder).toBe("Дом")
    expect(next.folders).toEqual([])
    expect(next.sectionPrefs?.empty).toContain("Игры")
  })

  it("слияние с существующим разделом без дублей меток", () => {
    const v = vault([
      note("Кино"), note("Входящие", ["кино"]),
      note("Кино", ["КИНО"])
    ])
    const preview = previewConvertFolder(v, "Кино")
    expect(preview.merges).toBe(true)
    const next = convertFolderToSection(v, "Кино")
    expect(next.notes[2].tags).toEqual(["КИНО"])
  })

  it("превращение внутрь существующего раздела", () => {
    const v = vault([note("А/Б"), note("А/Б/В")])
    const next = convertFolderToSection(v, "А/Б", "Хобби")
    expect(next.notes.map(n => n.tags)).toEqual(
      [["Хобби/Б"], ["Хобби/Б/В"]])
  })

  it("пустая папка становится пустым разделом, цвет переносится", () => {
    const v = vault([], [{ path: "Идеи", color: "blue" }])
    const next = convertFolderToSection(v, "Идеи")
    expect(next.sectionPrefs?.empty).toEqual(["Идеи"])
    expect(next.sectionPrefs?.colors).toEqual({ "идеи": "blue" })
    expect(next.folders).toEqual([])
  })

  it("корзина тоже превращается и считается отдельно", () => {
    const v = vault([note("А"), note("А/Б"), note("А", [], true)])
    const preview = previewConvertFolder(v, "А")
    expect(preview).toMatchObject(
      { direct: 1, nested: 1, trashed: 1, total: 3 })
    const next = convertFolderToSection(v, "А")
    expect(next.notes[2]).toMatchObject(
      { folder: "Входящие", tags: ["А"], deleted: true })
  })

  it("защищённые папки нельзя превратить", () => {
    for (const path of ["Входящие", "Шаблоны", "Дневник/2026",
      "Импорт/Keep"]) {
      expect(protectedFolderReason(path)).toBeTruthy()
      expect(() => convertFolderToSection(vault([note(path)]), path))
        .toThrow()
    }
    expect(protectedFolderReason("Работа/Шаблоны")).toBeNull()
  })

  it("отмена возвращает папку, реестр и поля заметок", () => {
    const v = vault(
      [note("Игры", ["x"]), note("Игры/Сейвы")],
      [{ path: "Игры", color: "rose" }],
      { parents: { "кино": "Игры" } })
    const snapshot = snapshotConversion(v, "Игры")
    const converted = convertFolderToSection(v, "Игры")
    // Ярлык из превращённой папки поднялся в корень — убран.
    expect(converted.sectionPrefs?.parents).toEqual({})
    const restored = restoreConversion(converted, snapshot)
    expect(restored.notes.map(n => [n.folder, n.tags])).toEqual(
      [["Игры", ["x"]], ["Игры/Сейвы", []]])
    expect(restored.folders).toEqual([{ path: "Игры", color: "rose" }])
    expect(restored.sectionPrefs).toEqual({ parents: { "кино": "Игры" } })
  })
})

describe("разделы руками и ярлыки в папках", () => {
  it("пустой раздел создаётся и не дублируется", () => {
    const v = createSection(vault([note("Дом")]), "Хобби/Вело")
    expect(v.sectionPrefs?.empty).toEqual(["Хобби/Вело"])
    expect(() => createSection(v, "хобби/вело")).toThrow(/уже есть/)
    expect(() => createSection(v, "Дом")).toThrow(/папка/)
  })

  it("ярлык: добавить, перенести, убрать; заметки не трогаются", () => {
    let v = vault(
      [note("Работа"), note("Дом"), note("Входящие", ["кино"])],
      [{ path: "Работа" }, { path: "Дом" }])
    v = addSectionToFolder(v, "кино", "Работа")
    expect(v.sectionPrefs?.parents).toEqual({ "кино": "Работа" })
    expect(v.notes[2]).toMatchObject({ folder: "Входящие", tags: ["кино"] })
    v = addSectionToFolder(v, "кино", "Дом")
    expect(v.sectionPrefs?.parents).toEqual({ "кино": "Дом" })
    v = removeSectionFromFolder(v, "кино")
    expect(v.sectionPrefs?.parents).toEqual({})
  })

  it("ярлык нельзя повесить на папку и во Входящие", () => {
    const v = vault([note("Работа"), note("Входящие", ["кино"])])
    expect(() => addSectionToFolder(v, "Работа", "Работа")).toThrow(/папка/)
    expect(() => addSectionToFolder(v, "кино", "Входящие")).toThrow()
    expect(() => addSectionToFolder(v, "нет-такого", "Работа")).toThrow()
  })

  it("переименование папки двигает ярлыки, удаление поднимает", () => {
    let v: SectionVault = vault(
      [note("Работа"), note("Работа/Проекты")],
      [{ path: "Работа" }],
      { parents: { "кино": "Работа", "вело": "Работа/Проекты" } })
    v = moveFolder(v, "Работа", "Дело")
    expect(v.sectionPrefs?.parents).toEqual(
      { "кино": "Дело", "вело": "Дело/Проекты" })
    v = deleteFolder(v, "Дело", "keep-contents")
    // «кино» было в самой удалённой папке верхнего уровня — ярлык
    // убран; «вело» поднялось вместе с подпапкой.
    expect(v.sectionPrefs?.parents).toEqual({ "вело": "Проекты" })
  })

  it("удаление папки в корзину убирает ярлыки внутри", () => {
    const v = vault([note("Работа")], [{ path: "Работа" }],
      { parents: { "кино": "Работа" } })
    const next = deleteFolder(v, "Работа", "trash-contents")
    expect(next.sectionPrefs?.parents).toEqual({})
  })
})

describe("удаление пустого раздела", () => {
  it("удаляет из реестра и чистит parents/colors/icons/order", () => {
    const v = vault(
      [note("Дом"), note("Входящие", ["кино"])],
      [{ path: "Дом" }],
      {
        empty: ["Хобби", "Кино-клуб"],
        parents: { "хобби": "Дом", "кино": "Дом" },
        colors: { "хобби": "blue" },
        icons: { "хобби": "bike", "кино": "film" },
        order: ["кино", "хобби", "кино-клуб"],
        sort: "custom"
      })
    const next = deleteEmptySection(v, "ХОББИ")
    expect(next.sectionPrefs?.empty).toEqual(["Кино-клуб"])
    expect(next.sectionPrefs?.parents).toEqual({ "кино": "Дом" })
    expect(next.sectionPrefs?.colors).toBeUndefined()
    expect(next.sectionPrefs?.icons).toEqual({ "кино": "film" })
    expect(next.sectionPrefs?.order).toEqual(["кино", "кино-клуб"])
    expect(next.notes).toEqual(v.notes)
    expect(next.folders).toEqual(v.folders)
  })

  it("вложенные пустые подразделы уходят вместе с родителем", () => {
    const v = vault([], [], {
      empty: ["Хобби", "Хобби/Вело", "Хобби/Вело/Шоссе", "Дом"],
      parents: { "хобби/вело": "Работа" },
      order: ["хобби", "хобби/вело", "дом"]
    })
    const next = deleteEmptySection(v, "хобби")
    expect(next.sectionPrefs?.empty).toEqual(["Дом"])
    expect(next.sectionPrefs?.parents).toBeUndefined()
    expect(next.sectionPrefs?.order).toEqual(["дом"])
  })

  it("отказ для непустого: метка, вложенная метка, корзина", () => {
    const withTag = vault(
      [note("Входящие", ["Хобби"])], [], { empty: ["Хобби"] })
    expect(() => deleteEmptySection(withTag, "Хобби"))
      .toThrow(/не пустой/)
    const nested = vault(
      [note("Входящие", ["хобби/вело"])], [], { empty: ["Хобби"] })
    expect(() => deleteEmptySection(nested, "Хобби"))
      .toThrow(/не пустой/)
    const trashed = vault(
      [note("Входящие", ["Хобби"], true)], [], { empty: ["Хобби"] })
    expect(() => deleteEmptySection(trashed, "Хобби"))
      .toThrow(/не пустой/)
    // Ничего не изменилось.
    expect(trashed.sectionPrefs?.empty).toEqual(["Хобби"])
  })

  it("отказ для раздела-метки без записи в empty", () => {
    const v = vault([note("Входящие", ["кино"])])
    expect(() => deleteEmptySection(v, "кино")).toThrow(/реестра/)
    const noNotes = vault([], [], { empty: ["Хобби/Вело"] })
    // Родитель сам в реестре не числится — удалять нечего,
    // удаляется вложенный раздел по своему имени.
    expect(() => deleteEmptySection(noNotes, "Хобби")).toThrow(/реестра/)
    expect(deleteEmptySection(noNotes, "Хобби/Вело")
      .sectionPrefs?.empty).toEqual([])
  })
})

describe("переименование и перенос раздела в корень (1.0.13)", () => {
  it("Одежда/игры становится корневым «игры», подпути едут следом", () => {
    const v = vault([
      note("Входящие", ["Одежда/игры"]),
      note("Входящие", ["одежда/Игры/Сейвы", "любимое"]),
      note("Входящие", ["Одежда"]),
      note("Дом", [])
    ], [], {
      empty: ["Одежда/игры", "Одежда/игры/Сейвы"],
      parents: { "одежда/игры": "картинки" },
      icons: { "одежда/игры": "gamepad" },
      colors: { "одежда/игры": "blue" },
      order: ["одежда", "одежда/игры", "кино"]
    })
    const preview = previewRenameSection(v, "Одежда/игры", "игры")
    expect(preview).toMatchObject({ notes: 2, merges: false })
    const next = renameSection(v, "Одежда/игры", "игры", 999)
    expect(next.notes[0]).toMatchObject({ tags: ["игры"], updated: 999 })
    expect(next.notes[1].tags).toEqual(["игры/Сейвы", "любимое"])
    expect(next.notes[2].tags).toEqual(["Одежда"])
    expect(next.notes[3].updated).toBe(1)
    expect(next.sectionPrefs?.empty).toEqual(["игры", "игры/Сейвы"])
    expect(next.sectionPrefs?.parents).toEqual({ "игры": "картинки" })
    expect(next.sectionPrefs?.icons).toEqual({ "игры": "gamepad" })
    expect(next.sectionPrefs?.colors).toEqual({ "игры": "blue" })
    expect(next.sectionPrefs?.order).toEqual(["одежда", "игры", "кино"])
  })

  it("слияние с существующим корневым разделом без дублей меток", () => {
    const v = vault([
      note("Входящие", ["Одежда/игры", "ИГРЫ"]),
      note("Входящие", ["игры"])
    ], [], { icons: { "игры": "star", "одежда/игры": "gamepad" } })
    expect(previewRenameSection(v, "Одежда/игры", "игры").merges)
      .toBe(true)
    const next = renameSection(v, "Одежда/игры", "игры")
    expect(next.notes[0].tags).toEqual(["игры"])
    expect(next.sectionPrefs?.icons).toEqual({ "игры": "star" })
  })

  it("отмена по снимку возвращает метки и реестр", () => {
    const v = vault(
      [note("Входящие", ["Одежда/игры"])], [],
      { empty: ["Одежда/игры"] })
    const snapshot = snapshotSectionRename(v, "Одежда/игры")
    const renamed = renameSection(v, "Одежда/игры", "игры")
    const restored = restoreConversion(renamed, snapshot)
    expect(restored.notes[0].tags).toEqual(["Одежда/игры"])
    expect(restored.sectionPrefs?.empty).toEqual(["Одежда/игры"])
  })

  it("запрещает перенос внутрь себя, в папку и служебные имена", () => {
    const v = vault(
      [note("Входящие", ["Одежда/игры"])], [{ path: "игры" }])
    expect(() => renameSection(v, "Одежда/игры", "Одежда/игры/глубже"))
      .toThrow(/внутрь него самого/)
    expect(() => renameSection(v, "Одежда/игры", "игры"))
      .toThrow(/Такая папка уже есть/)
    expect(() => renameSection(v, "Одежда/игры", "Дневник"))
      .toThrow(/служебная/)
    expect(() => renameSection(v, "нет такого", "игры"))
      .toThrow(/Такого раздела нет/)
  })
})
