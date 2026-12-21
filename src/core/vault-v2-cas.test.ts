import { describe, expect, it } from "vitest"
import { deriveObjectId } from "./vault-v2"

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const enc = new TextEncoder()

async function makeKey(extractable: boolean) {
  return crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    extractable,
    ["encrypt", "decrypt"]
  )
}

describe("Keyed-CAS deriveObjectId", () => {
  it("produces deterministic RFC-4122 UUIDv4 even for non-extractable keys", async () => {
    const key = await makeKey(false)
    const data = enc.encode('{"title":"Покупки","body":"- [ ] Хлеб"}')

    const id1 = await deriveObjectId(key, "note", data)
    const id2 = await deriveObjectId(key, "note", data)

    expect(id1).toBe(id2)
    expect(id1).toMatch(UUID_V4)
  })

  it("separates domains by kind, content, and vault key (zero-knowledge)", async () => {
    const keyA = await makeKey(false)
    const keyB = await makeKey(false)
    const data1 = enc.encode("hello")
    const data2 = enc.encode("hello!")

    const aNote = await deriveObjectId(keyA, "note", data1)
    const aAttach = await deriveObjectId(keyA, "attachment", data1)
    const aOther = await deriveObjectId(keyA, "note", data2)
    const bNote = await deriveObjectId(keyB, "note", data1)

    expect(aNote).not.toBe(aAttach)
    expect(aNote).not.toBe(aOther)
    expect(aNote).not.toBe(bNote)
  })
})
