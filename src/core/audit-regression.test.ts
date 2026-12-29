import { describe, it, expect } from "vitest"
import { strToU8, zipSync } from "fflate"
import { archiveReader, archiveLimits, BackupLimit, checkInput } from "./backup-archive"
import { unzipChunked } from "./backup-unpack"
import { NoteIndex } from "./note-index"
import { newNote } from "./models"
import { collectTagStatistics } from "./organization/tags"
import { markTasks, rescheduleOverdueInNote, tasksFromNote } from "./tasks"
import { taskUndoRows, undoTaskDates } from "./task-undo"
import { PublicationTracker, storageFailure } from "../app/sync/sync-state"

const day = "2026-12-30"
const original = markTasks("- [ ] Первая 📅 2026-12-01\r\n- [ ] Вторая 📅 2026-12-02\r\nАбзац")
const reschedule = (body: string) => taskUndoRows("n", body,
  rescheduleOverdueInNote({ id: "n", body }, day).body)

describe("Пакетный перенос", () => {
  it("возвращает прежние сроки с CRLF", () => {
    const { rows, body } = reschedule(original)
    expect(undoTaskDates("n", body, rows)).toEqual({ body: original, restored: 2 })
  })
  it("не теряет параллельный ввод и не меняет отредактированную задачу", () => {
    const { rows, body } = reschedule(original)
    const current = "Новый абзац\n" + body.replace("Вторая", "Исправлено") + "!"
    const result = undoTaskDates("n", current, rows)
    expect(result.restored).toBe(1)
    expect(result.body).toBe(current.replace(day, "2026-12-01"))
  })
  it("не возвращает удалённую строку и не дублирует её при повторной отмене", () => {
    const { rows, body } = reschedule(original)
    const result = undoTaskDates("n", body.split("\n").slice(1).join("\n"), rows)
    expect(result.restored).toBe(1)
    expect(undoTaskDates("n", result.body, rows).restored).toBe(0)
    expect(result.body).not.toContain("Первая")
  })
  it("сохраняет выданный UUID старой задачи", () => {
    const { rows, body } = reschedule("- [ ] Задача due:: 2024-01-01")
    const result = undoTaskDates("n", body, rows)
    expect(tasksFromNote({ id: "n", body: result.body })[0]).toMatchObject({ id: rows[0].id, due: "2024-01-01" })
  })
})

describe("Контроль объёма резервной копии", () => {
  const zip = zipSync({ a: strToU8("первая"), b: strToU8("вторая") })
  it.each(["input", "entries", "expanded", "entry"])("учитывает бюджет %s", key => {
    expect(() => archiveReader({ ...archiveLimits, [key]: 1 })(zip, true)).toThrow(BackupLimit)
  })
  it("проверяет размер до чтения", () => {
    expect(() => checkInput(archiveLimits.input + 1)).toThrow(BackupLimit)
    expect(() => checkInput(archiveLimits.input)).not.toThrow()
  })
  it("собирает многоблочные данные без повреждения источника", async () => {
    const bytes = new Uint8Array(512000).fill(18)
    const input = zipSync({ file: bytes }, { level: 0 })
    const out = await unzipChunked(input)
    expect(out.file.length).toBe(bytes.length)
    expect(out.file.every(x => x === 18)).toBe(true)
    expect(input.byteLength).toBeGreaterThan(bytes.length)
  })
  it("поддерживает отмену", async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(unzipChunked(zip, undefined, controller.signal)).rejects.toMatchObject({ name: "AbortError" })
  })
})

it("индекс совпадает с полным пересчётом после правки и удаления на 1800 заметках", () => {
  const index = new NoteIndex()
  const notes = Array.from({ length: 1800 }, (_, i) => newNote(`Запись ${i} #тег${i % 37}`))
  const start = index.update(notes)
  const changed = notes.slice()
  changed[900] = { ...notes[900], body: "#новый" }
  const edited = index.update(changed)
  expect(edited.layout).toBe(start.layout)
  expect(edited.allTagNames).toEqual(collectTagStatistics(changed).map(t => t.name))
  changed.splice(900, 1)
  const removed = index.update(changed)
  expect(removed.allTagNames).toEqual(collectTagStatistics(changed).map(t => t.name))
  expect(removed.layout).not.toBe(start.layout)
})

it("таймаут публикации допускает распознавание своей версии ровно один раз", () => {
  const tracker = new PublicationTracker()
  tracker.remember("a", 3)
  expect(tracker.observe("a", 3)).toBe(true)
  expect(tracker.observe("a", 3)).toBe(false)
  tracker.remember("b", 4)
  expect(tracker.observe("other", 5)).toBe(false)
  expect(tracker.observe("b", 4)).toBe(false)
})
it("неопределённые результаты ограничены, при вытеснении нужен merge", () => {
  const tracker = new PublicationTracker()
  for (let i = 1; i <= 100; i++) tracker.remember(String(i), i)
  expect(tracker.observe("1", 1)).toBe(false)
  expect(tracker.observe("100", 100)).toBe(true)
})
it.each([["QuotaExceededError", "QUOTA_EXCEEDED"], ["AbortError", "TRANSACTION_ABORTED"],
  ["DataError", "INVALID_SNAPSHOT"], ["SecurityError", "STORAGE_UNAVAILABLE"], ["Other", "UNKNOWN"]])(
  "возвращает только код ошибки %s", (name, code) => {
    expect(storageFailure(new DOMException("Приватное содержание", name))).toBe(code)
  })
