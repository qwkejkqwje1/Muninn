import { defaultUrlTransform } from "react-markdown"
import { expect, it } from "vitest"
import { safeUrl } from "./inline-images"

it("safeUrl совпадает с react-markdown и не пропускает опасные схемы", () => {
  for (const url of ["https://a.b/c", "HTTP://x", "mailto:a@b", "javascript:alert(1)",
    "JaVaScRiPt:x", "data:text/html,x", "vbscript:x", " javascript:x", "/a:b",
    "a?x=1:2", "#a:b", "relative.png", "", ":x", "file:///etc", "xmpp:a", "irc:a"]) {
    expect(safeUrl(url), url).toBe(defaultUrlTransform(url))
  }
  expect(safeUrl("javascript:alert(1)")).toBe("")
})
