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

import { updateSelectedNotes } from "../core/organization/selection"

describe("bulk selection", () => {
  const notes = [
    { id: "a", color: "default", tags: ["дом"] },
    { id: "b", color: "default", tags: [] as string[] },
    { id: "c", color: "rose", tags: ["важное"] }
  ]

  it("updates only selected notes, once", () => {
    const next = updateSelectedNotes(
      notes,
      new Set(["a", "c"]),
      n => ({ ...n, color: "blue" })
    )
    expect(next.map(n => n.color)).toEqual(["blue", "default", "blue"])
    expect(notes[0].color).toBe("default")
  })

  it("adds a tag without duplicates", () => {
    const next = updateSelectedNotes(
      notes,
      new Set(["a", "b", "c"]),
      n => ({ ...n, tags: [...new Set([...n.tags, "важное"])] })
    )
    expect(next[0].tags).toEqual(["дом", "важное"])
    expect(next[1].tags).toEqual(["важное"])
    expect(next[2].tags).toEqual(["важное"])
  })

  it("empty selection changes nothing", () => {
    const next = updateSelectedNotes(
      notes,
      new Set<string>(),
      n => ({ ...n, color: "blue" })
    )
    expect(next).toEqual(notes)
  })
})
