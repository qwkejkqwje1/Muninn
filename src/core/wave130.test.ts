import { describe, expect, it } from "vitest"
import { zipSync, strToU8 } from "fflate"
import { MAX_RESTORE_BYTES, verifyBackupBytes } from "./backup-read"
import { toggleTaskAtLine } from "./tasks"

describe("1.0.30: копия, единое выполнение", () => {
  it("verifyBackupBytes: oversize и мусор не проходят", async () => {
    const big = new Uint8Array(MAX_RESTORE_BYTES + 1)
    expect((await verifyBackupBytes(big)).oversize).toBe(true)
    expect((await verifyBackupBytes(strToU8("не zip"))).ok).toBe(false)
    const noManifest = zipSync({ "header.json": strToU8("{}") })
    expect((await verifyBackupBytes(noManifest)).ok).toBe(false)
  })

  it("Т1: выполнение из редактора ставит дату и следующий повтор", () => {
    const body = "- [ ] Оплата 📅 2026-12-29 🔁 monthly"
    const next = toggleTaskAtLine(body, 0, "2026-12-29")
    expect(next).toContain("[x] Оплата")
    expect(next).toContain("✅ 2026-12-29")
    expect(next).toContain("[ ] Оплата")
    expect(next).toContain("📅 2027-01-29")
    // Снятие галочки дату убирает, повтор не плодит.
    const back = toggleTaskAtLine(next, 0, "2026-12-29")
    expect(back).not.toContain("✅")
  })
})
