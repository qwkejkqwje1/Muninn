import { expect, it } from "vitest"
import { orderSections } from "./section-icons"

it("свой порядок не отрывает подразделы от родителя", () => {
  const list = ["а", "а/1", "б"].map(path => ({ path }))
  expect(orderSections(list, ["б", "а"]).map(n => n.path)).toEqual(["б", "а", "а/1"])
  expect(orderSections(list)).toBe(list)
})
