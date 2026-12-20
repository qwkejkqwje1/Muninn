import { describe, expect, it } from "vitest"

import { KOOFR_PREFIX, KOOFR_WEBDAV_URL } from "./BackendsPanel"

// Значения из официальной справки Koofr: регистр в пути важен,
// опечатка здесь ломает подключение молча.
describe("пресет Koofr в помощнике подключения", () => {
  it("endpoint и папка подставляются точно как в справке Koofr", () => {
    expect(KOOFR_WEBDAV_URL).toBe("https://app.koofr.net/dav/Koofr")
    expect(KOOFR_PREFIX).toBe("muninn/")
  })
})
