import { describe, expect, it } from "vitest"

import { shouldAutoUpdate } from "./update-policy"

const openedAt = 1_000_000

describe("shouldAutoUpdate", () => {
  it("обновляет сама при открытии, пока владелец ничего не трогал", () => {
    expect(
      shouldAutoUpdate({
        now: openedAt + 3_000,
        openedAt,
        interacted: false,
        lastAutoUpdateAt: null
      })
    ).toBe(true)
  })

  it("не перезагружает посреди работы", () => {
    // 1.0.3: нетронутая вкладка обновляется сама и спустя время —
    // иначе старый клиент залипает на древнем precache.
    expect(
      shouldAutoUpdate({
        now: openedAt + 10 * 60_000,
        openedAt,
        interacted: false,
        lastAutoUpdateAt: null
      })
    ).toBe(true)
    expect(
      shouldAutoUpdate({
        now: openedAt + 3_000,
        openedAt,
        interacted: true,
        lastAutoUpdateAt: null
      })
    ).toBe(false)
  })

  it("не зацикливается, если автообновление только что было", () => {
    expect(
      shouldAutoUpdate({
        now: openedAt + 3_000,
        openedAt,
        interacted: false,
        lastAutoUpdateAt: openedAt - 10_000
      })
    ).toBe(false)
    expect(
      shouldAutoUpdate({
        now: openedAt + 3_000,
        openedAt,
        interacted: false,
        lastAutoUpdateAt: openedAt - 10 * 60_000
      })
    ).toBe(true)
  })
})
