import { describe, expect, it } from "vitest"
import { qrMatrix, qrSvgPath } from "./qr"
import { pairingQrText } from "./pairing"

describe("QR-рендер сопряжения", () => {
  it("ссылка сопряжения кодируется, угловые маркеры на месте", () => {
    const text = pairingQrText(
      "https://muninn.example",
      "11111111-1111-4111-8111-111111111111",
      "A".repeat(43))
    const { size, modules } = qrMatrix(text)
    expect(size).toBeGreaterThanOrEqual(41)
    expect((size - 17) % 4).toBe(0)
    // Finder-паттерны: тёмные углы и светлая рамка вокруг них.
    expect(modules[0][0]).toBe(true)
    expect(modules[0][size - 1]).toBe(true)
    expect(modules[size - 1][0]).toBe(true)
    expect(modules[7][7]).toBe(false)
    const svg = qrSvgPath(text)
    expect(svg.viewBox).toBe(`0 0 ${size + 8} ${size + 8}`)
    expect(svg.path.startsWith("M4 4h1v1h-1z")).toBe(true)
    expect(svg.path).not.toContain("NaN")
  })

  it("детерминирован и различает разные коды", () => {
    expect(qrSvgPath("muninn-pair-a")).toEqual(qrSvgPath("muninn-pair-a"))
    expect(qrSvgPath("muninn-pair-a").path)
      .not.toBe(qrSvgPath("muninn-pair-b").path)
  })
})
