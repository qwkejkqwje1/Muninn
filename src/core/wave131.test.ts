import { describe, expect, it } from "vitest"

import {
  markTasks, stripTaskMarkers, tasksFromNote, toggleTask, updateTask
} from "./tasks"
import { findOrphans } from "./orphans"
import { buildGcReport } from "./gc-report"
import {
  manifestReferencedIds, selectRestorePoints
} from "./restore-points"
import type { Manifest } from "./vault-v2-codec"

const U = (n: number) =>
  "00000000-0000-4000-8000-" + String(n).padStart(12, "0")
let counter = 100
const uuid = () => U(counter++)

describe("1.0.31 Т3: seriesId", () => {
  it("две одноимённые серии дают два следующих экземпляра", () => {
    counter = 100
    const body = [
      `- [ ] Проверить отчёт 📅 2026-12-29 🔁 every week <!-- muninn-task:${U(1)} -->`,
      "  продажи",
      `- [ ] Проверить отчёт 📅 2026-12-29 🔁 every week <!-- muninn-task:${U(2)} -->`,
      "  бухгалтерия"
    ].join("\n")
    const note = { id: "n1", body }
    const after1 = toggleTask(note, U(1), "2026-12-29", uuid)
    const second = tasksFromNote({ id: "n1", body: after1 })
      .find(t => t.id === U(2))!
    const after2 = toggleTask(
      { id: "n1", body: after1 }, second.id, "2026-12-29", uuid)
    const open = tasksFromNote({ id: "n1", body: after2 })
      .filter(t => !t.done && t.title === "Проверить отчёт")
    expect(open).toHaveLength(2)
    expect(open[0].seriesId).toBeTruthy()
    expect(open[1].seriesId).toBeTruthy()
    expect(open[0].seriesId).not.toBe(open[1].seriesId)
    expect(open.every(t => t.due === "2027-01-05")).toBe(true)
  })

  it("повторная доставка выполнения не создаёт третий экземпляр", () => {
    counter = 200
    const body =
      `- [ ] Оплатить 📅 2026-12-29 🔁 every month <!-- muninn-task:${U(3)} -->`
    const done = toggleTask({ id: "n", body }, U(3), "2026-12-29", uuid)
    // Снять и выполнить снова — следующий экземпляр уже есть.
    const undone = toggleTask({ id: "n", body: done }, U(3), "2026-12-29", uuid)
    const redone = toggleTask(
      { id: "n", body: undone }, U(3), "2026-12-29", uuid)
    const open = tasksFromNote({ id: "n", body: redone })
      .filter(t => !t.done && t.title === "Оплатить")
    expect(open).toHaveLength(1)
  })

  it("серия назначается при первой правке и переживает правку строки", () => {
    counter = 300
    const body = `- [ ] Дело <!-- muninn-task:${U(4)} -->`
    const withRepeat = updateTask(
      { id: "n", body }, U(4), { repeat: "weekly", due: "2026-12-30" }, uuid)
    const task = tasksFromNote({ id: "n", body: withRepeat })[0]
    expect(task.seriesId).toBe(U(300))
    expect(task.title).toBe("Дело")
    const renamed = updateTask(
      { id: "n", body: withRepeat }, U(4), { title: "Дело 2" }, uuid)
    expect(tasksFromNote({ id: "n", body: renamed })[0].seriesId)
      .toBe(U(300))
    expect(stripTaskMarkers(renamed)).not.toContain("muninn-")
  })

  it("старый клиент серию не стирает (симуляция формата 1.0.30)", () => {
    // Старый клиент: маркер задачи в конце строки, заголовок — всё
    // до него; правка переписывает строку из заголовка + маркер.
    const oldMarker =
      /[ \t]*<!--\s*muninn-task:([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\s*-->[ \t]*$/i
    counter = 400
    const body =
      `- [ ] Дело 📅 2026-12-29 🔁 every week <!-- muninn-task:${U(5)} -->`
    const done = toggleTask({ id: "n", body }, U(5), "2026-12-29", uuid)
    const line = done.split("\n").find(l => l.includes("muninn-series"))!
    // Старый клиент видит маркер задачи и заголовок с комментарием серии.
    expect(line.match(oldMarker)?.[1]).toBe(U(5))
    const oldTitle = line
      .replace(/^\s*[-*+] \[[ xX]\]\s*/, "").replace(oldMarker, "").trim()
    const oldRebuilt = `- [x] ${oldTitle} <!-- muninn-task:${U(5)} -->`
    // Новый клиент после правки старым серию по-прежнему читает.
    const reread = tasksFromNote({ id: "n", body: oldRebuilt })[0]
    expect(reread.seriesId).toBe(U(400))
    expect(reread.title).toBe("Дело")
    // markTasks старого формата: существующий маркер не трогается,
    // серия остаётся в строке.
    expect(markTasks(done, uuid)).toContain("muninn-series:" + U(400))
  })

  it("скопированная строка получает свою серию при markTasks", () => {
    counter = 500
    const line =
      `- [ ] Дело 🔁 every week <!-- muninn-series:${U(9)} --> <!-- muninn-task:${U(6)} -->`
    const marked = markTasks(line + "\n" + line, uuid)
    const tasks = tasksFromNote({ id: "n", body: marked })
    expect(tasks[0].seriesId).toBe(U(9))
    expect(tasks[1].seriesId).toBeTruthy()
    expect(tasks[1].seriesId).not.toBe(U(9))
    expect(tasks[1].id).not.toBe(U(6))
  })
})

describe("1.0.31: точки восстановления и GC", () => {
  it("выбор точек: пять последних и по одной на день за 30 дней", () => {
    const now = Date.UTC(2026, 11, 29, 12)
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => ({
        manifestId: "today-" + i, publishedAt: now - i * 3600000
      })),
      { manifestId: "yesterday", publishedAt: now - 86400000 },
      { manifestId: "yesterday-old", publishedAt: now - 86400000 - 3600000 },
      { manifestId: "day-29", publishedAt: now - 29 * 86400000 },
      { manifestId: "day-31", publishedAt: now - 31 * 86400000 }
    ]
    const ids = selectRestorePoints(rows, now).map(r => r.manifestId)
    expect(ids).toContain("today-0")
    expect(ids).toContain("today-4")
    expect(ids).not.toContain("today-5")
    expect(ids).toContain("yesterday")
    expect(ids).not.toContain("yesterday-old")
    expect(ids).toContain("day-29")
    expect(ids).not.toContain("day-31")
  })

  it("ссылки манифеста: заметки, refs, вложения, миниатюры, история, части", () => {
    const manifest = {
      schemaVersion: 2, vaultId: "v", generation: 7,
      notes: [{ id: "n1", objectId: U(11), hash: "h", refs: [U(12)] }],
      attachments: { img1: U(13) + ":hash" },
      thumbs: { img1: U(14) + ":hash" },
      history: { n1: [{ objectId: U(15), hash: "h", at: 1, refs: [U(16)] }] }
    } as unknown as Manifest
    const ids = manifestReferencedIds(U(10), manifest, [U(17)])
    for (const id of [U(10), U(11), U(12), U(13), U(14), U(15), U(16), U(17)])
      expect(ids.has(id)).toBe(true)
  })

  it("GC не удаляет объекты точки, удаляет настоящий мусор", () => {
    const state = {
      manifestId: U(20), generation: 2, chunks: [],
      noteObjects: {}, attachments: {}, history: {}
    } as never
    const vault = { notes: [] } as never
    const objects = [
      { id: U(20), kind: "manifest", size: 10, created: 1 },
      { id: U(21), kind: "manifest", size: 10, created: 1 },
      { id: U(22), kind: "note", size: 10, created: 1 },
      { id: U(23), kind: "attachment", size: 10, created: 1 },
      { id: U(24), kind: "note", size: 10, created: 1 }
    ]
    const protectedIds = new Set([U(21), U(22), U(23)])
    const plan = findOrphans(state, vault, objects, protectedIds)
    expect(plan.deleteIds).toEqual([U(24)])
    const report = buildGcReport(
      state, vault, objects, Date.now(), protectedIds)
    expect(report.candidates.map(c => c.id)).toEqual([U(24)])
  })
})
