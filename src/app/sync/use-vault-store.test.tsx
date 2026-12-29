// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  save: vi.fn(), persist: vi.fn(), remote: vi.fn(), reconcile: vi.fn(),
  quarantine: vi.fn(async () => 1), clear: vi.fn(async () => {})
}))
vi.mock("../../core/queue", () => ({
  savePendingDelta: m.save, clearPending: m.clear,
  quarantinePending: m.quarantine
}))
vi.mock("../../core/vault-v2", () => ({
  persistV2: m.persist, loadRemoteState: m.remote,
  loadHeaderWithDigest: vi.fn()
}))
vi.mock("../../core/reconcile", () => ({ reconcile: m.reconcile }))
vi.mock("../../core/lazy-thumb", () => ({ setThumbKey: () => {} }))
vi.mock("../../core/fast-cache", () => ({ saveFastSnapshot: vi.fn() }))
vi.mock("./use-widget-publisher", () => ({
  useWidgetPublisher: () => ({ publishWidgetFeed: vi.fn() })
}))

import { useVaultStore } from "./use-vault-store"
import { newNote } from "../../core/models"

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

function renderHook<T>(hook: () => T) {
  const result = {} as { current: T }
  function Probe() { result.current = hook(); return null }
  act(() => createRoot(document.createElement("div")).render(createElement(Probe)))
  return { result }
}

const note = (title: string) => ({ ...newNote(""), title })
const session = (notes = [note("старая")]) => ({
  key: {}, envelope: { revision: 1 },
  vault: { id: "v", notes, folders: [] },
  v2: { generation: 1, noteObjects: {}, attachments: {} }
}) as never
const titles = (notes: { title: string }[]) => notes.map(n => n.title).sort()
const add = (title: string) => (v: any) => ({ ...v, notes: [note(title), ...v.notes] })

beforeEach(() => {
  vi.resetAllMocks()
  m.save.mockResolvedValue({ changedCount: 1 })
  m.persist.mockImplementation(async (base, vault) => ({ ...base, vault }))
})

describe("P0-2: правка во время восстановления очереди", () => {
  it("не пишет на диск до восстановления и не теряет ни одну сторону", async () => {
    const initial = session()
    const { result } = renderHook(() => useVaultStore(initial, false))
    let done!: Promise<void>
    act(() => { done = result.current.commit(add("новая")).synced })
    expect(m.save).not.toHaveBeenCalled()
    await act(async () => {
      result.current.finishRestore({
        vault: { id: "v", notes: [note("из очереди")], folders: [] } as never,
        base: { generation: 1, noteObjects: {}, attachments: {} } as never
      })
      await done
    })
    expect(titles(result.current.sessionRef.current.vault.notes))
      .toEqual(["из очереди", "новая"])
    expect(titles(m.save.mock.calls[0][1].vault.notes))
      .toEqual(["из очереди", "новая"])
  })
})

describe("P0-3: запись на устройство не удалась", () => {
  it("правка остаётся неотправленной и видна ошибка", async () => {
    m.save.mockRejectedValue(new Error("quota"))
    m.persist.mockRejectedValue(new Error("offline"))
    const initial = session()
    const { result } = renderHook(() => useVaultStore(initial, false))
    act(() => result.current.finishRestore())
    await act(() => result.current.change(add("новая")))
    expect(result.current.pendingRef.current).toBe(true)
    expect(result.current.unsavedRef.current).toBe(true)
    expect(result.current.error).toContain("Не удалось сохранить на устройстве")
  })
})

describe("P0-1: отложенный конфликт", () => {
  it("применяется поверх текущих заметок, а не старого снимка", async () => {
    const initial = session()
    const { result } = renderHook(() => useVaultStore(initial, false))
    act(() => result.current.finishRestore())
    act(() => result.current.setConflict({
      result: { merged: [], conflicts: [] }, choices: {},
      remote: {} as never
    } as never))
    act(() => result.current.setLocalSession({
      ...result.current.sessionRef.current,
      vault: { id: "v", notes: [note("офлайн-правка")], folders: [] } as never
    }))
    m.remote.mockResolvedValue({
      vault: { notes: [], folders: [] }, state: { generation: 2 }, generation: 2
    })
    m.reconcile.mockImplementation(async (_k, _b, local) =>
      ({ merged: local, conflicts: [] }))
    await act(() => result.current.applyConflicts())
    expect(titles(m.persist.mock.calls[0][1].notes)).toEqual(["офлайн-правка"])
  })
})

describe("P0-4: правка во время ротации ключа", () => {
  it("повторяется поверх результата ротации", async () => {
    const initial = session()
    const { result } = renderHook(() => useVaultStore(initial, false))
    act(() => result.current.finishRestore())
    const hold = result.current.beginHold()
    act(() => { void result.current.commit(add("во время ротации")) })
    const out = result.current.endHold(hold,
      { id: "v", notes: [note("перешифрованная")] } as never)
    expect(titles(out.vault.notes))
      .toEqual(["во время ротации", "перешифрованная"])
  })
})

describe("импорт: changeDurable не врёт об успехе", () => {
  it("падает, когда не сохранилось ни на устройстве, ни в облаке", async () => {
    m.save.mockRejectedValue(new Error("quota"))
    m.persist.mockRejectedValue(new Error("offline"))
    const { result } = renderHook(() => useVaultStore(session(), false))
    act(() => result.current.finishRestore())
    await act(async () => {
      await expect(result.current.changeDurable(add("импорт")))
        .rejects.toThrow("ни на устройстве, ни в облаке")
    })
  })

  it("успешен по очереди на устройстве, даже если облако недоступно", async () => {
    m.persist.mockRejectedValue(new Error("offline"))
    const { result } = renderHook(() => useVaultStore(session(), false))
    act(() => result.current.finishRestore())
    await act(async () => {
      await result.current.changeDurable(add("импорт"))
    })
    expect(m.save).toHaveBeenCalled()
  })

  it("успешен по облаку, даже если запись на устройстве упала", async () => {
    m.save.mockRejectedValue(new Error("quota"))
    const { result } = renderHook(() => useVaultStore(session(), false))
    act(() => result.current.finishRestore())
    await act(async () => {
      await result.current.changeDurable(add("импорт"))
    })
    expect(m.persist).toHaveBeenCalled()
  })
})

describe("пакет C п.9a: непрочитанная очередь не блокирует запись до перезапуска", () => {
  it("карантин повторяется при записи; успех возобновляет сохранение на диск", async () => {
    const { result } = renderHook(() => useVaultStore(session(), false))
    act(() => result.current.finishRestore())
    act(() => result.current.markQueueRestoreFailed())
    const vault = result.current.sessionRef.current.vault

    // Карантин всё ещё падает: старая очередь не перезаписывается.
    m.quarantine.mockRejectedValueOnce(new Error("idb busy"))
    await expect(result.current.queueSnapshot(vault)).rejects.toThrow()
    expect(m.save).not.toHaveBeenCalled()

    // Следующая правка: карантин удался — запись на диск идёт.
    m.quarantine.mockResolvedValue(2)
    await act(async () => {
      await result.current.queueSnapshot(vault)
    })
    expect(m.quarantine).toHaveBeenCalledWith("v")
    expect(m.save).toHaveBeenCalledTimes(1)

    // Флаг снят: дальнейшие записи карантин не дёргают.
    m.quarantine.mockClear()
    await act(async () => {
      await result.current.queueSnapshot(vault)
    })
    expect(m.quarantine).not.toHaveBeenCalled()
    expect(m.save).toHaveBeenCalledTimes(2)
  })

  it("clearQueue уводит непрочитанную очередь в карантин, а не стирает", async () => {
    const { result } = renderHook(() => useVaultStore(session(), false))
    act(() => result.current.finishRestore())
    act(() => result.current.markQueueRestoreFailed())
    m.quarantine.mockResolvedValue(1)
    await act(async () => {
      await result.current.clearQueue("v")
    })
    expect(m.quarantine).toHaveBeenCalledWith("v")
    expect(m.clear).toHaveBeenCalledWith("v")
  })
})
