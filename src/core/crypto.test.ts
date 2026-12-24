import { describe, expect, it } from "vitest"

import {
  createVault,
  encryptVault,
  rekeyEnvelope,
  unlockVault
} from "./crypto"

import {
  newNote,
  tasksFromNote
} from "./models"

const PASSWORD = "correct horse battery staple"

describe("vault crypto", () => {
  it("creates and unlocks with the master password", async () => {
    const { session } = await createVault(PASSWORD)

    const opened = await unlockVault(
      session.envelope,
      PASSWORD
    )

    expect(opened.vault.id).toBe(session.vault.id)
    expect(opened.vault.notes).toEqual([])
  })

  it("rejects a wrong password", async () => {
    const { session } = await createVault(PASSWORD)

    await expect(
      unlockVault(session.envelope, "wrong password here")
    ).rejects.toThrow()
  })

  it("rejects short passwords at creation", async () => {
    await expect(createVault("short")).rejects.toThrow()
  })

  it("round-trips notes through encryption", async () => {
    const { session } = await createVault(PASSWORD)

    const note = newNote("секретная заметка\n- [ ] задача")
    note.title = "Тест"

    const next = await encryptVault(session, {
      ...session.vault,
      notes: [note]
    })

    expect(next.envelope.revision)
      .toBe(session.envelope.revision + 1)

    const serialized = JSON.stringify(next.envelope)
    expect(serialized).not.toContain("секретная")
    expect(serialized).not.toContain("Тест")

    const opened = await unlockVault(next.envelope, PASSWORD)
    expect(opened.vault.notes).toHaveLength(1)
    expect(opened.vault.notes[0].title).toBe("Тест")
    expect(opened.vault.notes[0].body).toContain("секретная")
  })

  it("detects tampered ciphertext", async () => {
    const { session } = await createVault(PASSWORD)

    const tampered = structuredClone(session.envelope)
    const cipher = tampered.dataBox.cipher
    tampered.dataBox.cipher =
      (cipher[0] === "A" ? "B" : "A") + cipher.slice(1)

    await expect(
      unlockVault(tampered, PASSWORD)
    ).rejects.toThrow()
  })

  it("detects a swapped revision (AAD binding)", async () => {
    const { session } = await createVault(PASSWORD)

    const tampered = structuredClone(session.envelope)
    tampered.revision += 1

    await expect(
      unlockVault(tampered, PASSWORD)
    ).rejects.toThrow()
  })

  it("unlocks with the recovery key and sets a new password", async () => {
    const { session, recovery } = await createVault(PASSWORD)

    expect(recovery).toMatch(/^[0-9a-f-]{71}$/)

    const opened = await unlockVault(
      session.envelope,
      recovery,
      true,
      "brand new password 42"
    )

    const reopened = await unlockVault(
      opened.envelope,
      "brand new password 42"
    )
    expect(reopened.vault.id).toBe(session.vault.id)

    await expect(
      unlockVault(opened.envelope, PASSWORD)
    ).rejects.toThrow()
  })

  it("rejects a wrong recovery key", async () => {
    const { session } = await createVault(PASSWORD)

    await expect(
      unlockVault(
        session.envelope,
        "00".repeat(32),
        true,
        "brand new password 42"
      )
    ).rejects.toThrow()
  })

  // Argon2 запускается 6 раз: на слабой машине тест не укладывается
  // в стандартные 5 с.
  it("changes master password and rotates recovery key", async () => {
    const { session, recovery: oldRecovery } = await createVault(
      "initial strong password 1"
    )
    const { envelope: nextEnv, recovery: newRecovery } = await rekeyEnvelope(
      session.envelope,
      "initial strong password 1",
      "rotated strong password 2",
      true
    )

    expect(newRecovery).toBeTruthy()
    expect(newRecovery).not.toBe(oldRecovery)

    await expect(
      unlockVault(nextEnv, "initial strong password 1")
    ).rejects.toThrow()

    const opened = await unlockVault(nextEnv, "rotated strong password 2")
    expect(opened.vault.id).toBe(session.vault.id)

    await expect(
      unlockVault(nextEnv, oldRecovery, true, "another password 333")
    ).rejects.toThrow()

    const recovered = await unlockVault(
      nextEnv,
      newRecovery!,
      true,
      "recovered password 444"
    )
    expect(recovered.vault.id).toBe(session.vault.id)
  }, 30_000)
})

describe("tasksFromNote", () => {
  it("extracts checkboxes and skips fenced code", () => {
    const note = newNote([
      "- [ ] первая",
      "- [x] вторая",
      "```",
      "- [ ] не задача",
      "```",
      "  * [X] третья",
      "обычный текст"
    ].join("\n"))

    const tasks = tasksFromNote(note)

    expect(tasks.map(t => [t.title, t.done])).toEqual([
      ["первая", false],
      ["вторая", true],
      ["третья", true]
    ])
  })
})
