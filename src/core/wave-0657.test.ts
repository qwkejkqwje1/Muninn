import { describe, expect, it } from "vitest"
import { createVault, envelopeSchema } from "./crypto"
import { generateInboxKeyPair, unsealInboxPayload } from "./inbox-crypto"
import { mergeNotes } from "./merge"
import { newNote } from "./models"
// @ts-expect-error — скрипт без типов
import { seal } from "../../scripts/seal-inbox.mjs"

describe("границы KDF (0.3)", () => {
  it("боевые параметры проходят, выход за границы отклонён", async () => {
    const { session } = await createVault("correct horse battery")
    const good = session.envelope
    expect(envelopeSchema.safeParse(good).success).toBe(true)
    for (const argon2 of [
      { m: 262144, t: 3, p: 1 }, { m: 4096, t: 3, p: 1 },
      { m: 32768, t: 1, p: 1 }, { m: 32768, t: 16, p: 1 },
      { m: 32768, t: 3, p: 8 }
    ]) expect(envelopeSchema.safeParse({ ...good, argon2 }).success).toBe(false)
    const pbkdf2 = { ...good, kdf: "PBKDF2-SHA256", argon2: undefined }
    expect(envelopeSchema.safeParse({ ...pbkdf2, iterations: 600000 }).success).toBe(true)
    for (const iterations of [1, 2000000])
      expect(envelopeSchema.safeParse({ ...pbkdf2, iterations }).success).toBe(false)
  })
})

describe("удалённое навсегда не воскресает (0.6а)", () => {
  const kept = newNote("остаётся")
  const gone = newNote("удалена")
  const base = { [kept.id]: { hash: "k" }, [gone.id]: { hash: "g" } }
  const hashes = { [kept.id]: "k", [gone.id]: "g" }
  const only = { [kept.id]: "k" }
  const ids = (r: { merged: { id: string }[] }) => r.merged.map(n => n.id)

  it("удалил remote, local не трогал", () => {
    expect(ids(mergeNotes(base, [kept, gone], hashes, [kept], only))).toEqual([kept.id])
  })
  it("удалил local, remote не трогал", () => {
    expect(ids(mergeNotes(base, [kept], only, [kept, gone], hashes))).toEqual([kept.id])
  })
  it("правка против удаления сохраняется в обе стороны", () => {
    const edited = { ...hashes, [gone.id]: "новый" }
    expect(ids(mergeNotes(base, [kept, gone], edited, [kept], only))).toContain(gone.id)
    expect(ids(mergeNotes(base, [kept], only, [kept, gone], edited))).toContain(gone.id)
  })
  it("новая заметка берётся, нечитаемая на другой стороне не теряется", () => {
    const fresh = newNote("новая")
    expect(ids(mergeNotes(base, [kept, gone, fresh],
      { ...hashes, [fresh.id]: "f" }, [kept], only))).toContain(fresh.id)
    expect(ids(mergeNotes(base, [kept, gone], hashes, [kept], only,
      new Map(), new Set([gone.id])))).toContain(gone.id)
  })
})

describe("scripts/seal-inbox.mjs", () => {
  it("конверт скрипта открывается клиентом", async () => {
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const pair = await generateInboxKeyPair(key)
    const sealed = await seal(pair.publicPem, { body: "привет", kind: "task" })
    expect(await unsealInboxPayload(key, pair, sealed))
      .toEqual({ body: "привет", kind: "task" })
  })
})
