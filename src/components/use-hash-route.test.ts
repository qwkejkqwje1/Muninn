import { expect, it } from "vitest"
import { buildRoute, parseRoute } from "./use-hash-route"

it("адрес папки разбирается обратно, мусор отбрасывается", () => {
  const hash = buildRoute("cards", "Работа/План #1")
  expect(parseRoute(hash)).toEqual({ page: "cards", folder: "Работа/План #1" })
  expect(parseRoute("#/tasks")).toEqual({ page: "tasks", folder: "" })
  expect(parseRoute("#/folder/%E0")).toBeNull()
  expect(parseRoute("#/нет")).toBeNull()
})
