import { readFileSync } from "node:fs"
import { describe, expect, it, vi } from "vitest"
import {
  clearPublicLinks, publicLinkRegistry, rememberPublicLink
} from "../core/external"

// Пакет C аудита: реестр публичных ссылок (ключи расшифровки в
// localStorage) не переживает блокировку и отзыв устройства, а
// диалог ключа восстановления не обещает лишнего.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8")
const calls = (source: string) =>
  source.split("clearPublicLinks()").length - 1

describe("пакет C: публичные ссылки и блокировка/отзыв", () => {
  it("clearPublicLinks стирает реестр с ключами", () => {
    const store = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) }
    })
    try {
      rememberPublicLink({
        id: "abc", title: "t", url: "https://x/?public=abc#key",
        createdAt: 1, expiresAt: 2
      })
      expect(publicLinkRegistry()).toHaveLength(1)
      clearPublicLinks()
      expect(publicLinkRegistry()).toEqual([])
      expect(store.has("muninn.publicLinks")).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("вызывается при блокировке, отзыве и неудачном входе доверенного", () => {
    // App: lock + onAccessRevoked + отказ доверенного входа.
    expect(calls(read("../App.tsx"))).toBeGreaterThanOrEqual(3)
    // CloudAccess: отзыв обнаружен при старте (оба пути 401/403).
    expect(calls(read("../components/CloudAccess.tsx")))
      .toBeGreaterThanOrEqual(2)
  })
})

describe("пакет C: диалог ключа восстановления", () => {
  it("не обещает «больше не покажем» и объясняет сбой публикации", () => {
    const unlock = read("../components/Unlock.tsx")
    expect(unlock).not.toContain("Больше мы его не покажем")
    // Честно: этот же ключ позже не показать, новый — в настройках.
    expect(unlock).toContain("не сможет показать этот же ключ позже")
    expect(unlock).toContain("выпустить новый ключ")
    // Сбой публикации: не закрывать вкладку, повтор той же кнопкой,
    // закрытие может означать другой ключ при новой попытке.
    expect(unlock).toContain("Хранилище ещё не создано")
    expect(unlock).toContain("не закрывайте вкладку")
    expect(unlock).toContain("будет выдан другой")
  })
})
