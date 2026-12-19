import type { Draft, ImportCandidate } from "./types"
import type { Note } from "../models"
export async function hash(n: Draft) {
  const normalized = [n.title, n.body].map((s) => s.normalize("NFC").replace(/\r\n?/g, "\n").trim())
  const data = new TextEncoder().encode(JSON.stringify([...normalized, n.created ?? 0]))
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("")
}
export async function dedupe(existing: Note[], items: ImportCandidate[]) {
  const ids = new Set(existing.map((n) => n.id.toLowerCase())),
    hashes = new Set<string>()
  for (const n of existing) hashes.add(await hash(n))
  for (const c of items) {
    const h = await hash(c.note),
      id = c.sourceId?.toLowerCase()
    c.duplicate = hashes.has(h) || (!!id && ids.has(id))
    if (!c.duplicate) {
      hashes.add(h)
      if (id) ids.add(id)
    }
  }
  return items.filter((c) => !c.duplicate)
}
