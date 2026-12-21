import { describe, expect, it } from "vitest"
import {
  createVault,
  rekeyEnvelope,
  rotateVaultKey,
  unlockVault
} from "./crypto"
import { newNote } from "./models"

describe("Argon2id KDF and full vaultKey rotation", () => {
  const pass1 = "correct-horse-battery-staple-1"
  const pass2 = "another-very-strong-passphrase-2"

  it("creates new vaults with Argon2id and unlocks cleanly", async () => {
    const { session, recovery } = await createVault(pass1)
    expect(session.envelope.kdf).toBe("Argon2id")
    expect(session.envelope.argon2).toEqual({ m: 32768, t: 3, p: 1 })

    const unlocked = await unlockVault(session.envelope, pass1)
    expect(unlocked.vault.id).toBe(session.vault.id)

    const viaRecovery = await unlockVault(session.envelope, recovery, true, pass2)
    expect(viaRecovery.envelope.kdf).toBe("Argon2id")
    expect(viaRecovery.vault.id).toBe(session.vault.id)
  }, 20000)

  it("upgrades legacy PBKDF2-SHA256 vaults to Argon2id on rekeyEnvelope", async () => {
    const { session } = await createVault(pass1, "PBKDF2-SHA256")
    expect(session.envelope.kdf).toBe("PBKDF2-SHA256")

    const { envelope: upgraded } = await rekeyEnvelope(
      session.envelope,
      pass1,
      pass2,
      false
    )
    expect(upgraded.kdf).toBe("Argon2id")
    const opened = await unlockVault(upgraded, pass2)
    expect(opened.vault.id).toBe(session.vault.id)
  }, 20000)

  it("rotates to a brand-new 256-bit vaultKey and fresh recovery key", async () => {
    const { session } = await createVault(pass1, "PBKDF2-SHA256")
    const note = newNote("Конфиденциальные данные")
    const hydrated = { ...session.vault, notes: [note] }

    const { session: rotated, recovery } = await rotateVaultKey(
      session.envelope,
      pass1,
      pass2,
      hydrated
    )
    expect(rotated.envelope.kdf).toBe("Argon2id")
    expect(rotated.key).not.toBe(session.key)
    expect(recovery).toMatch(/^[0-9a-f-]{71}$/)

    // Старый пароль больше не открывает новый заголовок
    await expect(unlockVault(rotated.envelope, pass1)).rejects.toThrow()
    // Новый пароль открывает cleanly
    const reopened = await unlockVault(rotated.envelope, pass2)
    expect(reopened.vault.id).toBe(session.vault.id)
  }, 25000)
})
