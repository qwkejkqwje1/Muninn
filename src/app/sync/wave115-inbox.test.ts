import { describe, expect, it, vi } from "vitest"

// Волна 1.0.15, п.6: команда виджета not-found не ack-ится в
// никуда. Она остаётся в очереди ящика, владелец видит тост и
// запись в журнале диагностики, повторная доставка после прихода
// заметки применяет команду один раз.

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (init: unknown) => [
    typeof init === "function" ? (init as () => unknown)() : init,
    () => {}
  ]
}))

const ack = vi.hoisted(() => vi.fn(async (_ids: string[]) => {}))
const diag = vi.hoisted(() => vi.fn())
vi.mock("../../core/cloud-client", () => ({
  fetchInbox: async () => [{
    id: "item-1", mode: "note", title: "",
    body: "MUNINN-WIDGET-V1:payload",
    folder: "", tags: [], createdAt: 1
  }],
  ackInbox: ack,
  issueWidgetToken: async () => ({ token: "t" }),
  revokeWidgetToken: async () => {}
}))
vi.mock("../../core/diag-log", () => ({ logDiag: diag }))
vi.mock("../../components/ConfirmDialog", () => ({
  copyTextDialog: async () => {}
}))
vi.mock("../../core/widget", async importOriginal => {
  const actual = await importOriginal<typeof import("../../core/widget")>()
  return {
    ...actual,
    unwrapWidgetKey: async () => new Uint8Array(32),
    decryptWidgetCommand: async () => ({
      kind: "command",
      commandId: "cmd-1",
      op: "setDone",
      noteId: "n1",
      taskId: "n1:0",
      done: true
    })
  }
})

import { useInbox } from "./use-inbox"

describe("1.0.15 п.6: команда виджета not-found", () => {
  it("не ack-ится, видна владельцу, после прихода заметки применяется один раз", async () => {
    ack.mockClear()
    diag.mockClear()
    const setToast = vi.fn()
    const sessionRef = {
      current: {
        key: {},
        vault: {
          schemaVersion: 1,
          id: "11111111-1111-4111-8111-111111111111",
          folders: [],
          notes: [] as Record<string, unknown>[],
          widgetKey: { wrapped: { iv: "iv", cipher: "cipher" } },
          widgetCommands: [] as string[]
        }
      }
    }
    const commit = vi.fn((transform: (v: typeof sessionRef.current.vault) =>
      typeof sessionRef.current.vault) => {
      sessionRef.current.vault = transform(sessionRef.current.vault)
      return { stored: Promise.resolve(), synced: Promise.resolve(), durable: Promise.resolve(true) }
    })
    const inbox = useInbox({
      sessionRef,
      change: vi.fn(),
      commit,
      restored: Promise.resolve(),
      setToast,
      writing: { current: false },
      conflictRef: { current: null }
    } as never)

    // Заметки n1 на устройстве ещё нет: команда не подтверждена,
    // сохранять нечего, владелец предупреждён.
    expect(await inbox.pullInbox()).toBe(0)
    expect(ack).not.toHaveBeenCalled()
    expect(commit).not.toHaveBeenCalled()
    expect(setToast).toHaveBeenCalledTimes(1)
    expect(setToast.mock.calls[0][0].text).toContain("ждёт заметку")
    expect(diag).toHaveBeenCalledTimes(1)
    expect(diag.mock.calls[0][1]).toContain("cmd-1")

    // Повторная доставка той же команды: не теряется, дублей и
    // повторных предупреждений не плодит.
    expect(await inbox.pullInbox()).toBe(0)
    expect(ack).not.toHaveBeenCalled()
    expect(setToast).toHaveBeenCalledTimes(1)
    expect(diag).toHaveBeenCalledTimes(1)

    // Заметка приехала с другого устройства: та же доставка
    // применяет команду и только теперь подтверждает item.
    sessionRef.current.vault.notes = [{
      id: "n1", title: "Дела", body: "- [ ] дело", folder: "",
      tags: [], images: [], created: 1, updated: 1
    }]
    expect(await inbox.pullInbox()).toBe(1)
    expect(sessionRef.current.vault.notes[0].body).toContain("[x]")
    expect(sessionRef.current.vault.widgetCommands).toContain("cmd-1")
    expect(ack).toHaveBeenCalledTimes(1)
    expect(ack.mock.calls[0][0]).toEqual(["item-1"])

    // Ack потерялся и сервер доставил ещё раз: дедуп по commandId,
    // задача не перещёлкивается, item подтверждается повторно.
    const bodyAfter = sessionRef.current.vault.notes[0].body
    expect(await inbox.pullInbox()).toBe(0)
    expect(sessionRef.current.vault.notes).toHaveLength(1)
    expect(sessionRef.current.vault.notes[0].body).toBe(bodyAfter)
    expect(ack).toHaveBeenCalledTimes(2)
    expect(ack.mock.calls[1][0]).toEqual(["item-1"])
  })
})
