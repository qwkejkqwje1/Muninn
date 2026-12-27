import { describe, expect, it } from "vitest"

import {
  hasUnsavedQuickInput,
  setUnsavedQuickInput,
  shouldAutoUpdate,
  subscribeUnsavedQuickInput
} from "./update-policy"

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

  it("не перезагружает с несохранённым текстом быстрого ввода", () => {
    // 1.0.4: клиппер передал вырезку в нетронутую вкладку, владелец
    // её ещё не сохранил — автообновление стёрло бы текст.
    const base = {
      now: openedAt + 10 * 60_000,
      openedAt,
      interacted: false,
      lastAutoUpdateAt: null
    }
    expect(shouldAutoUpdate({ ...base, hasUnsavedQuickInput: true }))
      .toBe(false)
    // После сохранения/очистки ввода автообновление снова разрешено.
    expect(shouldAutoUpdate({ ...base, hasUnsavedQuickInput: false }))
      .toBe(true)
  })

  it("флаг быстрого ввода уведомляет подписчиков при изменениях", () => {
    let calls = 0
    const unsubscribe = subscribeUnsavedQuickInput(() => {
      calls += 1
    })
    try {
      setUnsavedQuickInput(true)
      setUnsavedQuickInput(true)
      expect(hasUnsavedQuickInput()).toBe(true)
      expect(calls).toBe(1)
      setUnsavedQuickInput(false)
      expect(hasUnsavedQuickInput()).toBe(false)
      expect(calls).toBe(2)
    } finally {
      unsubscribe()
      setUnsavedQuickInput(false)
    }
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
