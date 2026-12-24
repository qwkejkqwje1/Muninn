import { describe, expect, it, vi } from "vitest"
import { linkPreview, parsePage, publicUrl } from "./link-preview.js"

const html = (body, headers = {}) => new Response(body,
  { headers: { "Content-Type": "text/html", ...headers } })

describe("превью ссылок", () => {
  it("пускает только публичные http(s)-адреса", () => {
    expect(publicUrl("https://funpay.com/lots/offer?id=1")).not.toBeNull()
    for (const bad of ["ftp://a.ru", "http://127.0.0.1", "http://2130706433",
      "http://[::1]", "http://localhost", "http://nas.local",
      "http://127.0.0.1.nip.io", "http://10.0.0.5.example.com",
      "https://u:p@a.ru", "https://a.ru:8443"]) {
      expect(publicUrl(bad), bad).toBeNull()
    }
  })

  it("берёт og-заголовок и раскрывает сущности", () => {
    expect(parsePage(
      "<title>x</title><meta content='A &amp; B' property='og:title'>"
    ).title).toBe("A & B")
  })

  it("читает windows-1251 и отдаёт картинку", async () => {
    const page = new Uint8Array([
      ...new TextEncoder().encode("<title>"), 0xcc, 0xe8, 0xf0,
      ...new TextEncoder().encode(
        "</title><meta property=og:x><meta property=\"og:image\" content=\"/i.png\">")
    ])
    const fetcher = vi.fn(async url => url.endsWith("/i.png")
      ? new Response(new Uint8Array([1, 2, 3]),
        { headers: { "Content-Type": "image/png" } })
      : html(page, { "Content-Type": "text/html; charset=windows-1251" }))
    expect(await linkPreview("https://a.ru/", fetcher))
      .toEqual({ title: "Мир", image: "AQID", imageType: "image/png" })
  })

  it("не идёт по переадресации на внутренний адрес", async () => {
    const fetcher = vi.fn(async () => new Response(null,
      { status: 302, headers: { Location: "http://127.0.0.1/" } }))
    expect(await linkPreview("https://a.ru/", fetcher)).toBeNull()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
