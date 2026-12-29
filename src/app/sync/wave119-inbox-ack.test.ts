import { describe, expect, it, vi } from "vitest"

// 1.0.19 (A, второй опрос): заметка из inbox уже в памяти, но
// не сохранена (unsaved). Дубликат на следующем опросе нельзя
// ack-нуть, пока повторное сохранение не станет durable.

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (init: unknown) => [
    typeof init === "function" ? (init as () => unknown)() : init,
    () => {}
  ]
}))

const ack = vi.hoisted(() => vi.fn(async (_ids: string[]) => {}))
vi.mock("../../core/cloud-client", () => ({
  fetchInbox: async () => [{
    id: "22222222-2222-4222-8222-222222222222",
    mode: "note", title: "Из inbox", body: "тело",
    folder: "", tags: [], createdAt: 1
  }],
  ackInbox: ack,
  issueWidgetToken: async () => ({ token: "t" }),
  revokeWidgetToken: async () => {}
}))
vi.mock("../../core/diag-log", () => ({ logDiag: vi.fn() }))
vi.mock("../../components/ConfirmDialog", () => ({
  copyTextDialog: async () => {}
}))

import { useInbox } from "./use-inbox"

describe("1.0.19 A: inbox duplicate ack gated on durable", () => {
  it("does not ack unsaved duplicate; acks after durable retry", async () => {
    ack.mockClear()
    const sessionRef = {
      current: {
        key: {},
        vault: {
          schemaVersion: 1,
          id: "11111111-1111-4111-8111-111111111111",
          folders: [],
          notes: [{
            id: "22222222-2222-4222-8222-222222222222",
            title: "Из inbox", body: "тело", folder: "Входящие",
            tags: [], created: 1, updated: 1, images: []
          }],
          widgetCommands: [] as string[]
        }
      }
    }
    let durable = false
    const commit = vi.fn((transform: (v: never) => never) => {
      sessionRef.current.vault =
        transform(sessionRef.current.vault as never)
      return {
        stored: Promise.resolve(),
        synced: Promise.resolve(),
        durable: Promise.resolve(durable)
      }
    })
    const inbox = useInbox({
      sessionRef,
      change: vi.fn(),
      commit,
      restored: Promise.resolve(),
      setToast: vi.fn(),
      writing: { current: false },
      conflictRef: { current: null },
      unsavedRef: { current: true }
    } as never)

    expect(await inbox.pullInbox()).toBe(0)
    expect(commit).toHaveBeenCalled()
    expect(ack).not.toHaveBeenCalled()

    durable = true
    expect(await inbox.pullInbox()).toBe(0)
    expect(ack).toHaveBeenCalledWith(
      ["22222222-2222-4222-8222-222222222222"])
  })
})
