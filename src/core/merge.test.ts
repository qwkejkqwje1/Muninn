import { describe, expect, it } from "vitest"

import { combineField, mergeFields, mergeList } from "./merge"
import { newNote, type Note } from "./models"

function note(patch: Partial<Note> = {}): Note {
  return {
    ...newNote("первый\n\nвторой\n\nтретий"),
    id: "11111111-1111-4111-8111-111111111111",
    title: "Заметка",
    folder: "Папка",
    created: 1,
    updated: 1,
    ...patch
  }
}

const image = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  name: id + ".png",
  type: "image/png" as const,
  objectId: "22222222-2222-4222-8222-222222222222",
  hash: "hash-" + id,
  ...patch
})

const file = (id: string, patch: Record<string, unknown> = {}) => ({
  id,
  name: id + ".pdf",
  type: "application/pdf",
  size: 10,
  objectId: "33333333-3333-4333-8333-333333333333",
  hash: "hash-" + id,
  ...patch
})

describe("combineField: body", () => {
  it("разные абзацы сливаются, одна строка — конфликт", () => {
    const base = note()
    const local = note({ body: "первый правка\n\nвторой\n\nтретий" })
    const remote = note({ body: "первый\n\nвторой\n\nтретий правка" })
    expect(combineField("body", base, local, remote)).toEqual({
      merged: true,
      value: "первый правка\n\nвторой\n\nтретий правка"
    })
    expect(combineField("body", base,
      note({ body: "моя\n\nвторой\n\nтретий" }),
      note({ body: "чужая\n\nвторой\n\nтретий" })))
      .toEqual({ merged: false })
  })

  it("без предка body не сливается (reconcile скачает предка)", () => {
    expect(combineField("body", undefined,
      note({ body: "моя" }), note({ body: "чужая" })))
      .toEqual({ merged: false })
  })

  it("маркер задачи одной стороны не теряется при правке другой", () => {
    const id = "11111111-1111-4111-8111-111111111111"
    const base = note({ body: "- [ ] дело\nхвост" })
    const local = note({
      body: `- [ ] дело <!-- muninn-task:${id} -->\nхвост`
    })
    const remote = note({ body: "- [ ] дело\nхвост правка" })
    expect(combineField("body", base, local, remote)).toEqual({
      merged: true,
      value: `- [ ] дело <!-- muninn-task:${id} -->\nхвост правка`
    })
    // И при правке самой строки задачи другой стороной.
    const edited = note({ body: "- [x] дело сделано\nхвост" })
    expect(combineField("body", base, local, edited)).toEqual({
      merged: true,
      value: `- [x] дело сделано <!-- muninn-task:${id} -->\nхвост`
    })
  })

  it("лимит body 1M", () => {
    const base = note({ body: "база" })
    const local = note({ body: "я".repeat(1_000_001) })
    const remote = note({ body: "база\nчужая строка" })
    expect(combineField("body", base, local, remote))
      .toEqual({ merged: false })
  })
})

describe("combineField: tags", () => {
  it("remote + локальные добавления − локальные удаления", () => {
    const base = note({ tags: ["а", "б"] })
    const local = note({ tags: ["а", "в"] }) // удалил б, добавил в
    const remote = note({ tags: ["а", "б", "г"] }) // добавил г
    expect(combineField("tags", base, local, remote))
      .toEqual({ merged: true, value: ["а", "г", "в"] })
  })

  it("тождество тега без регистра и пробелов", () => {
    const base = note({ tags: ["Кино"] })
    const local = note({ tags: [" кино ", "Дом"] })
    const remote = note({ tags: ["Кино", "Работа"] })
    expect(combineField("tags", base, local, remote))
      .toEqual({ merged: true, value: ["Кино", "Работа", "Дом"] })
  })

  it("лимит tags 100 и отсутствие предка", () => {
    const tags = (prefix: string) =>
      Array.from({ length: 60 }, (_, i) => prefix + i)
    expect(combineField("tags", note({ tags: [] }),
      note({ tags: tags("л") }), note({ tags: tags("у") })))
      .toEqual({ merged: false })
    expect(combineField("tags", undefined,
      note({ tags: ["а"] }), note({ tags: ["б"] })))
      .toEqual({ merged: false })
  })
})

describe("combineField: images/files", () => {
  it("объединение по id, OCR не теряется и не конфликтует", () => {
    const base = note({ images: [image("a")] })
    const local = note({ images: [image("a", { ocr: "чек" }), image("b")] })
    const remote = note({ images: [image("a"), image("c")] })
    const result = combineField("images", base, local, remote)
    expect(result.merged).toBe(true)
    if (result.merged) {
      expect(result.value.map(item => item.id)).toEqual(["a", "c", "b"])
      expect(result.value[0].ocr).toBe("чек")
    }
  })

  it("тот же id с разным содержимым — конфликт", () => {
    const base = note({ images: [image("a")] })
    const local = note({ images: [image("a", { hash: "другой" })] })
    const remote = note({ images: [image("a"), image("b")] })
    expect(combineField("images", base, local, remote))
      .toEqual({ merged: false })
  })

  it("список длиннее 10 — конфликт", () => {
    const many = (prefix: string) =>
      Array.from({ length: 6 }, (_, i) => image(prefix + i))
    expect(combineField("images", note({ images: [] }),
      note({ images: many("л") }), note({ images: many("у") })))
      .toEqual({ merged: false })
  })

  it("удаление вложения против его правки — конфликт, против тишины — удаление", () => {
    const base = note({ files: [file("a")] })
    const local = note({ files: [] })
    const edited = note({ files: [file("a", { hash: "новый" }), file("b")] })
    expect(combineField("files", base, local, edited))
      .toEqual({ merged: false })
    const kept = note({ files: [file("a"), file("b")] })
    expect(combineField("files", base, local, kept)).toEqual({
      merged: true,
      value: [file("b")]
    })
  })
})

describe("combineField: скалярные поля и mergeFields целиком", () => {
  it("title/color/folder, изменённые обеими по-разному, — конфликт", () => {
    const base = note()
    expect(combineField("title", base,
      note({ title: "моё" }), note({ title: "чужое" })))
      .toEqual({ merged: false })
    expect(combineField("color", base,
      note({ color: "blue" }), note({ color: "rose" })))
      .toEqual({ merged: false })
    expect(combineField("folder", base,
      note({ folder: "Дом" }), note({ folder: "Работа" })))
      .toEqual({ merged: false })
  })

  it("папка смысловно: регистр/слэши/«Входящие» не конфликт", () => {
    const base = note({ folder: "Импорт/Keep" })
    const merged = mergeFields(base,
      note({ folder: "импорт / keep/", updated: 5 }),
      note({ folder: "ИМПОРТ//KEEP", updated: 6 }))
    expect(merged).not.toBeNull()
    expect(merged!.folder).toBe("ИМПОРТ//KEEP")
  })

  it("слияние по полям 0.6.46 не сломано: разные поля с двух сторон", () => {
    const base = note()
    const local = note({ body: "первый правка\n\nвторой\n\nтретий", updated: 2 })
    const remote = note({ color: "blue", pinned: true, updated: 3 })
    const merged = mergeFields(base, local, remote)!
    expect(merged.body).toBe(local.body)
    expect(merged.color).toBe("blue")
    expect(merged.pinned).toBe(true)
  })

  it("body и tags одновременно с двух сторон сливаются без диалога", () => {
    const base = note({ tags: ["а"] })
    const local = note({
      body: "первый правка\n\nвторой\n\nтретий", tags: ["а", "локальный"]
    })
    const remote = note({
      body: "первый\n\nвторой\n\nтретий правка", tags: ["а", "удалённый"]
    })
    const merged = mergeFields(base, local, remote)!
    expect(merged.body).toBe("первый правка\n\nвторой\n\nтретий правка")
    expect(merged.tags).toEqual(["а", "удалённый", "локальный"])
  })

  it("удаление против правки содержимого — по-прежнему конфликт", () => {
    const base = note()
    const local = note({ deleted: true })
    const remote = note({ body: "первый правка\n\nвторой\n\nтретий" })
    expect(mergeFields(base, local, remote)).toBeNull()
  })

  it("перестановка картинок — правка владельца, не «то же самое»", () => {
    const base = note({ images: [image("a"), image("b"), image("c")] })
    const local = note({
      images: [image("c"), image("a"), image("b")], updated: 2
    })
    // Remote не трогал картинки (у него тот же список, что в базе):
    // берётся порядок local.
    const untouched = note({
      title: "Новый заголовок",
      images: [image("a"), image("b"), image("c")], updated: 3
    })
    const merged = mergeFields(base, local, untouched)!
    expect(merged.images.map(i => i.id)).toEqual(["c", "a", "b"])
    expect(merged.title).toBe("Новый заголовок")

    // Remote добавил картинку: перестановка local сохраняется,
    // новая уходит в конец.
    const added = note({
      images: [image("a"), image("b"), image("c"), image("d")], updated: 3
    })
    const withAdded = mergeFields(base, local, added)!
    expect(withAdded.images.map(i => i.id)).toEqual(["c", "a", "b", "d"])

    // Обе переставили по-разному — конфликт, а не тихая потеря.
    const other = note({
      images: [image("b"), image("c"), image("a")], updated: 3
    })
    expect(mergeFields(base, local, other)).toBeNull()
  })
})

describe("mergeList", () => {
  it("без предка — объединение по ключу, разное содержимое — null", () => {
    const key = (item: { id: string }) => item.id
    const same = (a: { id: string; v: number }, b: { id: string; v: number }) =>
      a.v === b.v
    expect(mergeList(undefined,
      [{ id: "a", v: 1 }, { id: "b", v: 2 }],
      [{ id: "a", v: 1 }, { id: "c", v: 3 }], key, same))
      .toEqual([{ id: "a", v: 1 }, { id: "c", v: 3 }, { id: "b", v: 2 }])
    expect(mergeList(undefined,
      [{ id: "a", v: 1 }], [{ id: "a", v: 2 }], key, same)).toBeNull()
  })

  it("порядок: одна сторона переставила, другая не трогала — её порядок", () => {
    const key = (item: { id: string }) => item.id
    const same = (a: { id: string }, b: { id: string }) => a.id === b.id
    const base = [{ id: "a" }, { id: "b" }, { id: "c" }]
    expect(mergeList(base, [{ id: "c" }, { id: "a" }, { id: "b" }],
      base, key, same)).toEqual([{ id: "c" }, { id: "a" }, { id: "b" }])
    // Перестановка на remote при нетронутой local — тоже её порядок.
    expect(mergeList(base, base, [{ id: "b" }, { id: "c" }, { id: "a" }],
      key, same)).toEqual([{ id: "b" }, { id: "c" }, { id: "a" }])
  })

  it("порядок: перестановка + добавление на другой стороне не теряется", () => {
    const key = (item: { id: string }) => item.id
    const same = (a: { id: string }, b: { id: string }) => a.id === b.id
    const base = [{ id: "a" }, { id: "b" }, { id: "c" }]
    const merged = mergeList(base, [{ id: "c" }, { id: "a" }, { id: "b" }],
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }], key, same)
    expect(merged).toEqual([{ id: "c" }, { id: "a" }, { id: "b" }, { id: "d" }])
  })

  it("порядок: обе стороны переставили по-разному — конфликт", () => {
    const key = (item: { id: string }) => item.id
    const same = (a: { id: string }, b: { id: string }) => a.id === b.id
    const base = [{ id: "a" }, { id: "b" }, { id: "c" }]
    expect(mergeList(base, [{ id: "c" }, { id: "b" }, { id: "a" }],
      [{ id: "b" }, { id: "c" }, { id: "a" }], key, same)).toBeNull()
  })

  it("порядок: одинаковая перестановка с двух сторон — не конфликт", () => {
    const key = (item: { id: string }) => item.id
    const same = (a: { id: string }, b: { id: string }) => a.id === b.id
    const base = [{ id: "a" }, { id: "b" }, { id: "c" }]
    expect(mergeList(base, [{ id: "c" }, { id: "b" }, { id: "a" }],
      [{ id: "c" }, { id: "b" }, { id: "a" }], key, same))
      .toEqual([{ id: "c" }, { id: "b" }, { id: "a" }])
  })
})
