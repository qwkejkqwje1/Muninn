import { describe, expect, it, vi } from "vitest"
import {
  deleteTask, isValidDateStr, nextRepeatDate, rescheduleOverdueInNote,
  taskBlockInfo, tasksFromNote, toggleTask, updateTask
} from "./tasks"
import { clearPin, loadPinRecord, setPin, verifyPin } from "./pin-lock"

const note = (body: string) => ({ id: "n1", body })

describe("1.0.32 Т4: даты повторов", () => {
  it("ежемесячный якорь не сползает: 31 янв → 28 фев → 31 мар", () => {
    expect(nextRepeatDate("2027-01-31", "monthly", 31)).toBe("2027-02-28")
    expect(nextRepeatDate("2027-02-28", "monthly", 31)).toBe("2027-03-31")
    expect(nextRepeatDate("2028-01-31", "monthly", 31)).toBe("2028-02-29")
    expect(nextRepeatDate("2028-02-29", "monthly", 31)).toBe("2028-03-31")
  })

  it("выполнение ежемесячной сохраняет якорь в следующем экземпляре", () => {
    const body = "- [ ] Оплата 📅 2027-01-31 🔁 every month" +
      " <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->"
    const once = toggleTask(note(body),
      "11111111-1111-4111-8111-111111111111", "2027-01-31")
    const next = tasksFromNote(note(once)).find(t => !t.done)!
    expect(next.due).toBe("2027-02-28")
    expect(next.repeatAnchor).toBe(31)
    const twice = toggleTask(note(once), next.id, "2027-02-28")
    expect(tasksFromNote(note(twice)).find(t => !t.done)?.due)
      .toBe("2027-03-31")
  })

  it("schedule: просроченная еженедельная сохраняет день недели", () => {
    // Срок — понедельник 2026-12-07, выполнено в среду 2026-12-23.
    const body = "- [ ] Отчёт 📅 2026-12-07 🔁 every week" +
      " <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->"
    const out = toggleTask(note(body),
      "11111111-1111-4111-8111-111111111111", "2026-12-23")
    expect(tasksFromNote(note(out)).find(t => !t.done)?.due)
      .toBe("2026-12-28")
  })

  it("done: следующий срок от дня выполнения", () => {
    const body = "- [ ] Отчёт 📅 2026-12-07 🔁 every week" +
      " <!-- muninn-repeat:mode=done -->" +
      " <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->"
    const out = toggleTask(note(body),
      "11111111-1111-4111-8111-111111111111", "2026-12-23")
    const next = tasksFromNote(note(out)).find(t => !t.done)!
    expect(next.due).toBe("2026-12-30")
    expect(next.repeatMode).toBe("done")
  })

  it("режим повтора правится через updateTask и переживает чтение", () => {
    const body = "- [ ] Дело 📅 2026-12-07 🔁 every week" +
      " <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->"
    const out = updateTask(note(body),
      "11111111-1111-4111-8111-111111111111", { repeatMode: "done" })
    expect(tasksFromNote(note(out))[0].repeatMode).toBe("done")
  })

  it("невозможная дата сроком не считается", () => {
    expect(isValidDateStr("2027-02-28")).toBe(true)
    expect(isValidDateStr("2027-02-30")).toBe(false)
    expect(isValidDateStr("2027-13-01")).toBe(false)
    const tasks = tasksFromNote(note("- [ ] Дело 📅 2027-02-30"))
    expect(tasks[0].due).toBeUndefined()
    expect(tasks[0].title).toBe("Дело")
  })
})

describe("1.0.32 Т6: удаление с подзадачами", () => {
  const body = [
    "- [ ] Родитель <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->",
    "  - [ ] Ребёнок",
    "  описание",
    "- [ ] Сосед"
  ].join("\n")
  const id = "11111111-1111-4111-8111-111111111111"

  it("считает дочерние строки и подзадачи", () => {
    expect(taskBlockInfo(note(body), id))
      .toEqual({ childLines: 2, childTasks: 1 })
  })

  it("keep-children поднимает детей и сохраняет описание", () => {
    const out = deleteTask(note(body), id, "keep-children")
    expect(out).toContain("- [ ] Ребёнок")
    expect(out).toContain("описание")
    expect(out).not.toContain("Родитель")
    expect(tasksFromNote(note(out)).map(t => t.title))
      .toEqual(["Ребёнок", "Сосед"])
  })

  it("block удаляет весь блок", () => {
    const out = deleteTask(note(body), id, "block")
    expect(out).toBe("- [ ] Сосед")
  })
})

describe("1.0.32 Т7: массовый перенос только видимых", () => {
  it("onlyIds ограничивает перенос", () => {
    const body = [
      "- [ ] Видимая 📅 2026-12-01 <!-- muninn-task:11111111-1111-4111-8111-111111111111 -->",
      "- [ ] Скрытая 📅 2026-12-01 <!-- muninn-task:22222222-2222-4222-8222-222222222222 -->"
    ].join("\n")
    const res = rescheduleOverdueInNote(note(body), "2026-12-29",
      new Set(["11111111-1111-4111-8111-111111111111"]))
    expect(res.moved).toBe(1)
    const tasks = tasksFromNote(note(res.body))
    expect(tasks[0].due).toBe("2026-12-29")
    expect(tasks[1].due).toBe("2026-12-01")
  })
})

describe("1.0.32 В3: PIN", () => {
  it("PIN хранится хэшем и проверяется", async () => {
    const map = new Map<string, string>()
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k)
    })
    await setPin("1234")
    const record = loadPinRecord()!
    expect(record.hash).not.toContain("1234")
    expect(await verifyPin("1234")).toBe(true)
    expect(await verifyPin("9999")).toBe(false)
    clearPin()
    expect(loadPinRecord()).toBeNull()
    await expect(setPin("12")).rejects.toThrow()
  })
})
