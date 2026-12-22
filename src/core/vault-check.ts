import { getObjectFresh } from "./cloud-client"
import type { Session } from "./crypto"
import { decryptObject } from "./vault-v2"

// Скачивает и расшифровывает всё, на что ссылается хранилище, включая историю.
export async function checkVault(
  session: Session, onProgress?: (done: number, total: number) => void
): Promise<{ total: number; broken: string[] }> {
  const state = session.v2
  if (!state?.manifestId) throw new Error("Нет активного манифеста.")
  const refs = new Map<string, string>([[state.manifestId, "manifest"]])
  for (const id of state.chunks ?? []) refs.set(id, "manifest")
  const notes = [
    ...Object.values(state.noteObjects),
    ...(state.damaged ?? []).map(d => d.entry),
    ...Object.values(state.history ?? {}).flat()
  ]
  for (const note of notes) {
    for (const id of note.refs ?? []) refs.set(id, "attachment")
    refs.set(note.objectId, "note")
  }
  for (const ref of Object.values(state.attachments)) {
    refs.set(ref.split(":")[0], "attachment")
  }
  const broken: string[] = []
  let done = 0
  await Promise.all([...refs].map(async ([id, kind]) => {
    try {
      await decryptObject(session.key, id, kind, await getObjectFresh(id))
    } catch {
      broken.push(id)
    }
    onProgress?.(++done, refs.size)
  }))
  return { total: refs.size, broken }
}
