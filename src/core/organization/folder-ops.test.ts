import { describe, expect, it } from "vitest"
import {
  allFolderPaths, buildFullTree, createFolder, deleteFolder,
  folderOptions, mergeFolderMeta, moveFolder, moveFolderInto,
  setFolderColor, setFolderOrder, type FolderVault
} from "./folder-ops"

const note = (folder: string, deleted = false) =>
  ({ folder, deleted, updated: 1 })
const vault = (folders: string[], metas: string[] = []): FolderVault => ({
  notes: folders.map(f => note(f)),
  folders: metas.map(path => ({ path }))
})

describe("папки: структура", () => {
  it("пустая папка существует и видна в дереве", () => {
    const v = createFolder(vault(["Работа"]), "Идеи/Черновики")
    const tree = buildFullTree(v)
    const ideas = tree.find(n => n.name === "Идеи")!
    expect(ideas.empty).toBe(true)
    expect(ideas.children[0].path).toBe("Идеи/Черновики")
    expect(tree.find(n => n.name === "Работа")!.empty).toBe(false)
  })

  it("счётчики складываются вверх по дереву", () => {
    const tree = buildFullTree(vault(["А/Б", "А/Б", "А"]))
    expect(tree[0].totalCount).toBe(3)
    expect(tree[0].directCount).toBe(1)
    expect(tree[0].children[0].totalCount).toBe(2)
  })

  it("корзина не создаёт папок, заметка без папки идёт во Входящие", () => {
    const v: FolderVault = { notes: [note("", false), note("Удалённая", true)], folders: [] }
    expect(allFolderPaths(v)).toEqual(["Входящие"])
  })

  it("не создаёт дубликат и пустое имя", () => {
    expect(() => createFolder(vault(["Дом"]), "Дом")).toThrow(/уже есть/)
    expect(() => createFolder(vault([]), "  ")).toThrow()
  })
})

describe("папки: переименование и перенос", () => {
  it("переименование переносит подпапки и заметки", () => {
    const v = moveFolder(vault(["Работа", "Работа/Проекты/А"]), "Работа", "Дело")
    expect(v.notes.map(n => n.folder)).toEqual(["Дело", "Дело/Проекты/А"])
  })

  it("пустая папка при переименовании не теряется", () => {
    const v = moveFolder(vault([], ["Идеи/Черновики"]), "Идеи", "Мысли")
    expect(allFolderPaths(v)).toContain("Мысли/Черновики")
    expect(allFolderPaths(v)).not.toContain("Идеи")
  })

  it("перенос внутрь другой папки", () => {
    const v = moveFolderInto(vault(["Идеи", "Работа"]), "Идеи", "Работа")
    expect(v.notes.map(n => n.folder)).toEqual(["Работа/Идеи", "Работа"])
  })

  it("перенос в корень", () => {
    const v = moveFolderInto(vault(["Работа/Идеи"]), "Работа/Идеи", "")
    expect(v.notes[0].folder).toBe("Идеи")
  })

  it("слияние: содержимое попадает в существующую папку, мета цели побеждает", () => {
    let v = vault(["А", "Б"], [])
    v = setFolderColor(v, "Б", "blue")
    v = setFolderColor(v, "А", "rose")
    const merged = moveFolder(v, "А", "Б")
    expect(merged.notes.map(n => n.folder)).toEqual(["Б", "Б"])
    expect(merged.folders.find(m => m.path === "Б")!.color).toBe("blue")
    expect(merged.folders.some(m => m.path === "А")).toBe(false)
  })

  it("нельзя перенести папку в саму себя", () => {
    expect(() => moveFolder(vault(["А"]), "А", "А/Б")).toThrow(/внутрь себя/)
  })

  it("затронутые заметки получают новое время правки", () => {
    const v = moveFolder(vault(["А", "В"]), "А", "Б", 999)
    expect(v.notes[0].updated).toBe(999)
    expect(v.notes[1].updated).toBe(1)
  })
})

describe("папки: удаление", () => {
  it("keep-contents поднимает заметки и подпапки на уровень выше", () => {
    const v = deleteFolder(vault(["А/Б", "А/Б/В", "А"]), "А/Б", "keep-contents")
    expect(v.notes.map(n => n.folder)).toEqual(["А", "А/В", "А"])
  })

  it("удаление верхней папки: заметки во Входящие, подпапки наверх", () => {
    const v = deleteFolder(vault(["А", "А/Б"]), "А", "keep-contents")
    expect(v.notes.map(n => n.folder)).toEqual(["Входящие", "Б"])
  })

  it("trash-contents отправляет заметки в корзину, не стирает", () => {
    const v = deleteFolder(vault(["А", "А/Б", "В"]), "А", "trash-contents")
    expect(v.notes.map(n => n.deleted)).toEqual([true, true, false])
    expect(v.notes).toHaveLength(3)
  })

  it("реестр очищается от удалённой папки", () => {
    const v = deleteFolder(vault([], ["А", "А/Б", "В"]), "А", "trash-contents")
    expect(v.folders.map(m => m.path)).toEqual(["В"])
  })
})

describe("папки: порядок, цвет, слияние реестров", () => {
  it("порядок задаёт сортировку, остальные — по алфавиту", () => {
    let v = vault(["Альфа", "Бета", "Гамма"])
    v = setFolderOrder(v, ["Гамма", "Альфа"])
    expect(buildFullTree(v).map(n => n.name)).toEqual(["Гамма", "Альфа", "Бета"])
  })

  it("цвет ставится и снимается", () => {
    let v = setFolderColor(vault(["А"]), "А", "green")
    expect(buildFullTree(v)[0].color).toBe("green")
    v = setFolderColor(v, "А", undefined)
    expect(buildFullTree(v)[0].color).toBeUndefined()
  })

  it("mergeFolderMeta: объединение, локальная сторона главнее", () => {
    const merged = mergeFolderMeta(undefined,
      [{ path: "А", color: "blue" }], [{ path: "А", color: "rose" }, { path: "Б" }])
    expect(merged.find(m => m.path === "А")!.color).toBe("blue")
    expect(merged).toHaveLength(2)
  })

  it("mergeFolderMeta с предком: удаление и чужая смена цвета (1.0.15)", () => {
    const base = [{ path: "А", color: "blue" as const }, { path: "Б" }]
    // Локально А не трогали, удалённо перекрасили; Б локально
    // удалили, удалённо не трогали — Б не воскресает.
    const merged = mergeFolderMeta(base,
      [{ path: "А", color: "blue" }],
      [{ path: "А", color: "rose" }, { path: "Б" }])
    expect(merged).toEqual([{ path: "А", color: "rose" }])
  })

  it("folderOptions делает отступы по уровню", () => {
    const options = folderOptions(vault(["А/Б"]))
    expect(options[1].label.trim()).toBe("Б")
    expect(options[1].label.length).toBeGreaterThan(1)
  })
})
