import { describe, expect, it, vi } from "vitest"

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (init: unknown) => [
    typeof init === "function" ? (init as () => unknown)() : init,
    () => {}
  ]
}))
const ack = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("../../core/cloud-client", () => ({
  fetchInbox: async () => [{
    id: "1", mode: "note", title: "", body: "MUNINN-SEALED-V1:QQ==:QQ==:QQ==",
    folder: "", tags: [], createdAt: 1
  }],
  ackInbox: ack
}))

import { useInbox } from "./use-inbox"

describe("запечатанная запись без ключа", () => {
  it("остаётся в очереди и не превращается в заметку с шифротекстом", async () => {
    const change = vi.fn()
    const inbox = useInbox({
      sessionRef: { current: { vault: { notes: [], folders: [] } } },
      change, setToast: vi.fn(),
      writing: { current: false }, conflictRef: { current: null }
    } as never)
    expect(await inbox.pullInbox()).toBe(0)
    expect(change).not.toHaveBeenCalled()
    expect(ack).not.toHaveBeenCalled()
  })
})
