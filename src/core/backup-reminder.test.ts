import { afterEach, expect, it, vi } from "vitest"
import {
  backupReminderText, lastBackupAt, markBackupDownloaded
} from "./backup-reminder"

afterEach(() => vi.restoreAllMocks())

function stubStorage() {
  const map = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v)
  })
  return map
}

it("без копии честно говорит, что её не было", () => {
  stubStorage()
  expect(lastBackupAt()).toBeNull()
  expect(backupReminderText()).toContain("ещё не скачивалась")
})

it("метка пишется и старая копия напоминает о свежей", () => {
  stubStorage()
  const now = Date.UTC(2026, 11, 27)
  markBackupDownloaded(now - 40 * 86_400_000)
  expect(lastBackupAt()).toBe(now - 40 * 86_400_000)
  expect(backupReminderText(now)).toContain("больше месяца назад")
  markBackupDownloaded(now)
  expect(backupReminderText(now)).toContain("Последняя копия")
  expect(backupReminderText(now)).not.toContain("больше месяца")
})
