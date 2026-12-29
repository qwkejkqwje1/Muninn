import "fake-indexeddb/auto"
import { expect, it, vi } from "vitest"
import { newNote, type Vault } from "./models"
import { clearPending, restorePending, savePendingDelta } from "./queue"
import { markTasks, rescheduleOverdueInNote, tasksFromNote, toggleTask } from "./tasks"

it("сбой внутри записи дельты оставляет предыдущий снимок целиком", async () => {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  const vault: Vault = { schemaVersion: 1, id: crypto.randomUUID(),
    notes: [newNote("A1"), newNote("B1")], folders: [] }
  const base = { manifestId: "m1", generation: 1, noteObjects: {}, attachments: {} }
  const first = { vault, base, savedAt: 1, changed: 2 }
  await savePendingDelta(key, first)
  const put = IDBObjectStore.prototype.put
  let count = 0
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(
    function(this: IDBObjectStore, value, id) {
      if (++count === 2) throw new Error("simulated write failure")
      return put.call(this, value, id)
    })
  try {
    const notes = vault.notes.map(n => ({ ...n, body: n.body.replace("1", "2") }))
    await expect(savePendingDelta(key, {
      ...first, vault: { ...vault, notes }, savedAt: 2
    })).rejects.toThrow("simulated write failure")
  } finally { spy.mockRestore() }
  const restored = await restorePending(key, vault.id, {
    vault: { ...vault, notes: [] }, v2: base
  })
  await clearPending(vault.id)
  expect(restored?.savedAt).toBe(1)
  expect(restored?.vault.notes.map(n => n.body)).toEqual(["A1", "B1"])
})

const note = (body: string) => ({ id: "n", body })
it("выполнить, отменить и снова выполнить с нормализацией после каждой правки", () => {
  let body = markTasks("- [ ] Отчёт 📅 2026-12-29 🔁 every week")
  const id = tasksFromNote(note(body))[0].id
  for (let i = 0; i < 3; i++) {
    body = markTasks(toggleTask(note(body), id, "2026-12-29"))
  }
  const tasks = tasksFromNote(note(body))
  expect(tasks.filter(t => !t.done).map(t => t.due)).toEqual(["2027-01-05"])
  expect(tasks[0].seriesId).toBe(tasks[1].seriesId)
})

it.each([
  ["2024-01-01", "every day", "2026-12-29", "2026-12-30"],
  ["2000-01-03", "every week", "2026-12-29", "2027-01-04"],
  ["2020-01-01", "every weekday", "2026-12-25", "2026-12-28"],
  ["1980-01-31", "every month", "2028-02-10", "2028-02-29"],
  ["1980-01-31", "every month", "2028-02-29", "2028-03-31"],
  ["2027-01-01", "every week <!-- muninn-repeat:mode=done -->", "2026-12-29", "2027-01-05"],
  ["2027-01-01", "every week", "2026-12-29", "2027-01-08"]
])("повтор %s %s при выполнении %s", (due, rule, today, expected) => {
  const n = note(`- [ ] Задача 📅 ${due} 🔁 ${rule}`)
  const out = toggleTask(n, "n:0", today)
  expect(tasksFromNote(note(out)).find(t => !t.done)?.due).toBe(expected)
})

it("массовая правка сохраняет другие строки, CRLF, UUID и якорь", () => {
  const body = markTasks("Заголовок\r\n- [ ] A 📅 2026-02-01 🔁 every month\r\n- [ ] B due:: 2026-01-10\r\n- [x] C 📅 2026-01-01")
  const prev = tasksFromNote(note(body))
  const result = rescheduleOverdueInNote(note(body), "2026-12-29")
  const tasks = tasksFromNote(note(result.body))
  expect(result.moved).toBe(2)
  expect(tasks.map(t => t.id)).toEqual(prev.map(t => t.id))
  expect(tasks.map(t => t.due)).toEqual(["2026-12-29", "2026-12-29", "2026-01-01"])
  expect(tasks[0].repeatAnchor).toBe(29)
  expect(result.body.split("\r\n")).toHaveLength(4)
})
