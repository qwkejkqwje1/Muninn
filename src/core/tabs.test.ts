import { expect, it } from "vitest"
import { closeTab, openTab, pruneTabs, scrollKey } from "./tabs"

it("вкладка не дублируется, новая добавляется в конец", () => {
  expect(openTab(["a", "b"], "a")).toEqual(["a", "b"])
  expect(openTab(["a", "b"], "c")).toEqual(["a", "b", "c"])
})

it("закрытие активной вкладки активирует соседнюю", () => {
  expect(closeTab(["a", "b", "c"], "b", "b"))
    .toEqual({ ids: ["a", "c"], activeId: "c" })
  expect(closeTab(["a", "b", "c"], "c", "c"))
    .toEqual({ ids: ["a", "b"], activeId: "b" })
  expect(closeTab(["a"], "a", "a")).toEqual({ ids: [], activeId: null })
})

it("закрытие неактивной вкладки не трогает активную", () => {
  expect(closeTab(["a", "b"], "b", "a")).toEqual({ ids: ["b"], activeId: "b" })
  expect(closeTab(["a"], "a", "нет")).toEqual({ ids: ["a"], activeId: "a" })
})

it("вкладки удалённых заметок чистятся, открытая новая сохраняется", () => {
  expect(pruneTabs(["a", "b", "c"], new Set(["a", "c"]))).toEqual(["a", "c"])
  expect(pruneTabs(["a", "new"], new Set(["a"]), "new")).toEqual(["a", "new"])
})

it("позиция списка своя у каждого раздела", () => {
  expect(scrollKey("cards", "Работа")).not.toBe(scrollKey("cards", ""))
  expect(scrollKey("tasks", "")).not.toBe(scrollKey("cards", ""))
})
