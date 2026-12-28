import { describe, expect, it } from "vitest"
import { placeForView } from "./navigation"

describe("placeForView: раздел не превращается в папку", () => {
  const notes = [{ tags: ["кино"] }, { tags: ["дом/кухня"] }]
  const folders = [{ path: "Дневник" }]
  const at = (view: string) => placeForView(view, notes, folders)

  it("метка остаётся меткой", () => {
    expect(at("кино")).toEqual({ folder: "Входящие", tags: ["кино"] })
    expect(at("дом")).toEqual({ folder: "Входящие", tags: ["дом"] })
  })
  it("папка остаётся папкой", () => {
    expect(at("Дневник")).toEqual({ folder: "Дневник", tags: [] })
    expect(at("Импорт/Google Keep"))
      .toEqual({ folder: "Импорт/Google Keep", tags: [] })
  })
  it("Входящие и общий список не создают разделов", () => {
    expect(at("__inbox__")).toEqual({ folder: "Входящие", tags: [] })
    expect(at("")).toEqual({ folder: "Входящие", tags: [] })
  })
})

describe("placeForView: пустой раздел и ярлык (1.0.12)", () => {
  it("заметка из пустого раздела получает метку, а не папку", () => {
    expect(placeForView("Хобби", [], [], ["Хобби"]))
      .toEqual({ folder: "Входящие", tags: ["Хобби"] })
    expect(placeForView("Хобби/Вело", [], [{ path: "Дом" }], ["Хобби"]))
      .toEqual({ folder: "Входящие", tags: ["Хобби/Вело"] })
  })
})
