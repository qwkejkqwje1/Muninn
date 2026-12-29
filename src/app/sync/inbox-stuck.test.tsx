// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

// Пакет C, п.7: нерасшифрованные записи inbox не копятся молча —
// счётчик виден в настройках, записи можно удалить через ack.
const m = vi.hoisted(() => ({
  ack: vi.fn(async (_ids: string[]) => 2),
  items: [] as Record<string, unknown>[]
}))
vi.mock("../../core/cloud-client", () => ({
  fetchInbox: async () => m.items,
  ackInbox: m.ack,
  issueWidgetToken: async () => ({ token: "t" }),
  revokeWidgetToken: async () => {}
}))
vi.mock("../../components/ConfirmDialog", () => ({
  copyTextDialog: async () => {}
}))

import { useInbox } from "./use-inbox"

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

function renderHook<T>(hook: () => T) {
  const result = {} as { current: T }
  function Probe() { result.current = hook(); return null }
  act(() => createRoot(document.createElement("div"))
    .render(createElement(Probe)))
  return { result }
}

const deps = () => ({
  sessionRef: {
    current: {
      key: {},
      vault: { id: "v", notes: [], folders: [], widgetCommands: [] }
    }
  },
  change: vi.fn(),
  commit: vi.fn(),
  restored: Promise.resolve(),
  setToast: vi.fn(),
  writing: { current: false },
  conflictRef: { current: null },
  unsavedRef: { current: false }
}) as never

beforeEach(() => {
  vi.clearAllMocks()
  m.items = [
    {
      id: "11111111-1111-4111-8111-111111111111", mode: "note",
      title: "", body: "MUNINN-SEALED-V1:QQ==:QQ==:QQ==",
      folder: "", tags: [], createdAt: 1
    },
    {
      id: "22222222-2222-4222-8222-222222222222", mode: "note",
      title: "", body: "MUNINN-WIDGET-V1:payload",
      folder: "", tags: [], createdAt: 2
    }
  ]
})

describe("пакет C п.7: нерасшифрованные записи inbox видны", () => {
  it("считает записи без ключа и удаляет их по ack", async () => {
    const { result } = renderHook(() => useInbox(deps()))
    await act(async () => {
      expect(await result.current.pullInbox()).toBe(0)
    })
    // Ничего не импортировано и не ack-нуто само, но счётчик есть.
    expect(m.ack).not.toHaveBeenCalled()
    expect(result.current.inboxStuck.map(i => i.reason).sort())
      .toEqual(["no-key", "widget-no-key"])
    expect(result.current.inboxStuck
      .find(i => i.reason === "no-key")?.body)
      .toContain("MUNINN-SEALED-V1:")

    await act(async () => {
      expect(await result.current.deleteStuckInbox()).toBe(2)
    })
    expect([...m.ack.mock.calls[0][0]].sort()).toEqual([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222"
    ])
    expect(result.current.inboxStuck).toEqual([])
  })

  it("пустая очередь сбрасывает счётчик", async () => {
    const { result } = renderHook(() => useInbox(deps()))
    await act(async () => { await result.current.pullInbox() })
    expect(result.current.inboxStuck).toHaveLength(2)
    m.items = []
    await act(async () => { await result.current.pullInbox() })
    expect(result.current.inboxStuck).toEqual([])
  })
})
