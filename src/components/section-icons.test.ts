import { expect, it } from "vitest"
import { orderSections, sortSections } from "./section-icons"

it("свой порядок не отрывает подразделы от родителя", () => {
  const list = ["а", "а/1", "б"].map(path => ({ path }))
  expect(orderSections(list, ["б", "а"]).map(n => n.path)).toEqual(["б", "а", "а/1"])
  expect(orderSections(list)).toBe(list)
})

const node = (path: string, count: number, pinned = false) => ({
  path,
  name: path.split("/").pop() ?? path,
  count,
  pinned
})

it("сортировка разделов: алфавит, количество, своя", () => {
  const list = [node("б", 5), node("а", 1), node("в", 5), node("г", 0, true)]
  expect(sortSections(list, { sort: "alpha" }).map(n => n.path))
    .toEqual(["г", "а", "б", "в"])
  expect(sortSections(list, { sort: "count" }).map(n => n.path))
    .toEqual(["г", "б", "в", "а"])
  expect(sortSections(list, { sort: "custom", order: ["в", "а"] })
    .map(n => n.path)).toEqual(["в", "а", "б", "г"])
  // Без явного режима: есть свой порядок — пользовательская,
  // нет — по алфавиту (поведение до 0.6.45).
  expect(sortSections(list, { order: ["в"] })[0].path).toBe("в")
  expect(sortSections(list, {})[0].path).toBe("г")
})

it("сортировка не отрывает подразделы от родителя", () => {
  const list = [node("б", 1), node("а", 9), node("а/я", 100), node("а/б", 2)]
  expect(sortSections(list, { sort: "count" }).map(n => n.path))
    .toEqual(["а", "а/я", "а/б", "б"])
})
