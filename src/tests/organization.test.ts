import { describe, expect, it } from "vitest"
import { extractHashtags, normalizeTag, tagMatches } from "../core/organization/tags"
import { buildFolderTree, belongsToFolder } from "../core/organization/folders"
import { applyFormatting } from "../core/editor/formatting"

describe("organization", () => {
  it("extracts hashtags, ignores code", () => {
    expect(extractHashtags("текст #работа/проекты и #дом")).toContain("работа/проекты")
    expect(extractHashtags("`#работа`")).toEqual([])
  })
  it("normalizes and matches nested tags", () => {
    expect(normalizeTag("#Работа")).toBe("работа")
    expect(tagMatches("работа/проекты", "работа")).toBe(true)
  })
  it("builds nested folder tree", () => {
    const tree = buildFolderTree([
      { folder: "Работа/Проекты", deleted: false },
      { folder: "Работа", deleted: false },
      { folder: "Дом", deleted: true }
    ])
    expect(tree).toHaveLength(1)
    expect(tree[0].children[0].path).toBe("Работа/Проекты")
    expect(belongsToFolder("Работа/Проекты", "Работа")).toBe(true)
  })
  it("applies bold formatting", () => {
    const edit = applyFormatting("привет мир", 7, 10, "bold")
    expect(edit.value).toContain("**мир**")
  })
})
