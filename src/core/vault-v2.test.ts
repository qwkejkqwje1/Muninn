import { describe, expect, it } from "vitest"
import { encryptObject, decryptObject } from "./vault-v2"

describe("vault v2 objects", () => {
  it("round-trips and binds AAD to object id and kind", async () => {
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const data = new TextEncoder().encode("привет, Muninn")
    const cipher = await encryptObject(key, "obj-1", "note", data)
    expect(cipher).not.toEqual(data)
    const plain = await decryptObject(key, "obj-1", "note", cipher)
    expect(new TextDecoder().decode(plain)).toBe("привет, Muninn")
    await expect(decryptObject(key, "obj-2", "note", cipher)).rejects.toThrow()
    await expect(decryptObject(key, "obj-1", "attachment", cipher)).rejects.toThrow()
  })
})
