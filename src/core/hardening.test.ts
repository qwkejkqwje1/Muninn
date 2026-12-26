import { beforeEach, describe, expect, it } from "vitest"
import { base64, createVault } from "./crypto"
import { newNote } from "./models"
import { buildChunkedZipBytes, restoreChunkedZip } from "./portable"
import {
  RollbackError,
  assertNoRollback,
  clearRollbackWatermark,
  getLastSeenGeneration
} from "./rollback-guard"
import {
  decodeManifestBytes,
  encodeManifestBytes,
  padNoteJsonBytes
} from "./vault-v2"

const enc = new TextEncoder()
const dec = new TextDecoder()

describe("v2 manifest gzip compression & backwards compatibility", () => {
  it("compresses large manifests and decodes both gzipped and legacy plain JSON", async () => {
    const manifest = {
      schemaVersion: 2,
      vaultId: "11111111-1111-4111-8111-111111111111",
      generation: 42,
      notes: Array.from({ length: 200 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        objectId: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa="
      })),
      attachments: {}
    }
    const raw = enc.encode(JSON.stringify(manifest))
    const gz = await encodeManifestBytes(manifest)
    expect(gz.byteLength).toBeLessThan(raw.byteLength / 3)
    expect(await decodeManifestBytes(gz)).toEqual(manifest)
    // Legacy uncompressed manifest still decodes identically
    expect(await decodeManifestBytes(raw)).toEqual(manifest)
  })
})

describe("note payload 256-byte size padding", () => {
  it("pads short JSON payloads to multiples of 256 bytes while staying valid JSON", () => {
    const short = enc.encode('{"title":"PIN","body":"1234"}')
    const padded = padNoteJsonBytes(short)
    expect(padded.byteLength).toBe(256)
    expect(JSON.parse(dec.decode(padded))).toEqual({ title: "PIN", body: "1234" })
  })
})

describe("rollback-attack guard", () => {
  const vaultId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

  beforeEach(() => {
    clearRollbackWatermark(vaultId)
  })

  it("allows monotonic generations and rejects server rollback", () => {
    assertNoRollback(vaultId, 10)
    assertNoRollback(vaultId, 10)
    assertNoRollback(vaultId, 12)
    expect(getLastSeenGeneration(vaultId)).toBe(12)
    expect(() => assertNoRollback(vaultId, 11)).toThrow(RollbackError)
  })
})

describe(".muninn.zip chunked E2EE backup round-trip", () => {
  it("exports and restores notes and attachments with master password", async () => {
    const password = "correct-horse-battery-staple-2026"
    const { session } = await createVault(password)
    const note = newNote("Секретный текст заметки")
    note.title = "Тест бэкапа"
    note.images = [
      {
        id: crypto.randomUUID(),
        name: "pic.png",
        type: "image/png",
        data: base64(new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])),
        size: 8
      }
    ]
    const hydrated = { ...session.vault, notes: [note], searches: ["#работа чек"] }

    const zipBytes = await buildChunkedZipBytes(session, hydrated)
    const restored = await restoreChunkedZip(zipBytes, password)

    expect(restored.vault.id).toBe(session.vault.id)
    expect(restored.vault.notes).toHaveLength(1)
    expect(restored.vault.notes[0].title).toBe("Тест бэкапа")
    expect(restored.vault.notes[0].body).toBe("Секретный текст заметки")
    expect(restored.vault.notes[0].images[0].data).toBe(note.images[0].data)
    expect(restored.vault.searches).toEqual(["#работа чек"])
  })
})
