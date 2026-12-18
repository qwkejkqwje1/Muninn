import {
  base64, bytes64, createVault, unlockVault,
  type Envelope, type Session, type V2State
} from "./crypto"
import type { Note, Vault } from "./models"
import {
  getHead2, getObject, putObject, publishHead
} from "./cloud-client"

const enc = new TextEncoder()
const dec = new TextDecoder()
const HEADER_ID = "header"

interface Manifest {
  schemaVersion: 2
  vaultId: string
  generation: number
  notes: { id: string; objectId: string; hash: string }[]
  attachments: Record<string, string>
}

export async function encryptObject(
  key: CryptoKey, objectId: string, kind: string, bytes: Uint8Array
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, tagLength: 128,
      additionalData: enc.encode(`muninn-v2:${kind}:${objectId}`) },
    key, bytes as BufferSource))
  const out = new Uint8Array(12 + cipher.length)
  out.set(iv); out.set(cipher, 12)
  return out
}

export async function decryptObject(
  key: CryptoKey, objectId: string, kind: string, bytes: Uint8Array
): Promise<Uint8Array> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, 12) as BufferSource, tagLength: 128,
      additionalData: enc.encode(`muninn-v2:${kind}:${objectId}`) },
    key, bytes.slice(12) as BufferSource)
  return new Uint8Array(plain)
}

async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text))
  return base64(new Uint8Array(digest))
}

function notePayload(note: Note, attachments: Record<string, string>) {
  return {
    ...note,
    images: note.images.map(i => ({
      id: i.id, name: i.name, type: i.type,
      objectId: attachments[i.id]
    }))
  }
}

export async function loadHeader(): Promise<Envelope | null> {
  const head = await getHead2()
  if (!head.exists) return null
  const bytes = await getObject(HEADER_ID)
  return JSON.parse(dec.decode(bytes)) as Envelope
}

export async function persistV2(
  session: Session, vault: Vault
): Promise<Session> {
  const state: V2State = session.v2 ?? {
    manifestId: null, generation: 0, noteObjects: {}, attachments: {}
  }
  const attachments = { ...state.attachments }
  // Вложения: загружаем только новые/изменённые, бинарно, без Base64.
  for (const note of vault.notes) {
    for (const image of note.images) {
      const hash = await hashText(image.data)
      const current = attachments[image.id]
      if (current && current.endsWith(":" + hash)) continue
      const objectId = crypto.randomUUID()
      const cipher = await encryptObject(
        session.key, objectId, "attachment", bytes64(image.data))
      await putObject(objectId, "attachment", cipher)
      attachments[image.id] = objectId + ":" + hash
    }
  }
  const noteObjects: V2State["noteObjects"] = {}
  for (const note of vault.notes) {
    const payload = JSON.stringify(notePayload(note,
      Object.fromEntries(Object.entries(attachments)
        .map(([k, v]) => [k, v.split(":")[0]]))))
    const hash = await hashText(payload)
    const existing = state.noteObjects[note.id]
    if (existing && existing.hash === hash) {
      noteObjects[note.id] = existing
      continue
    }
    const objectId = crypto.randomUUID()
    const cipher = await encryptObject(
      session.key, objectId, "note", enc.encode(payload))
    await putObject(objectId, "note", cipher)
    noteObjects[note.id] = { objectId, hash }
  }
  const generation = state.generation + 1
  const manifest: Manifest = {
    schemaVersion: 2, vaultId: vault.id, generation,
    notes: vault.notes.map(n => ({
      id: n.id, objectId: noteObjects[n.id].objectId,
      hash: noteObjects[n.id].hash
    })),
    attachments
  }
  const manifestId = crypto.randomUUID()
  await putObject(manifestId, "manifest", await encryptObject(
    session.key, manifestId, "manifest",
    enc.encode(JSON.stringify(manifest))))
  await publishHead(state.manifestId, manifestId, generation)
  return {
    key: session.key, vault,
    envelope: { ...session.envelope, revision: generation },
    v2: { manifestId, generation, noteObjects, attachments }
  }
}

export async function createV2(password: string) {
  const created = await createVault(password)
  await putObject(HEADER_ID, "header",
    enc.encode(JSON.stringify(created.session.envelope)))
  const session = await persistV2(created.session, created.session.vault)
  return { session, recovery: created.recovery }
}

export async function openV2(
  header: Envelope, secret: string,
  recoveryMode = false, newPassword?: string
): Promise<Session> {
  const unlocked = await unlockVault(header, secret, recoveryMode, newPassword)
  const head = await getHead2()
  if (!head.exists || !head.manifestId)
    throw new Error("Облачное хранилище не найдено.")
  const manifest = JSON.parse(dec.decode(await decryptObject(
    unlocked.key, head.manifestId, "manifest",
    await getObject(head.manifestId)))) as Manifest
  const notes: Note[] = []
  for (const entry of manifest.notes) {
    const payload = JSON.parse(dec.decode(await decryptObject(
      unlocked.key, entry.objectId, "note",
      await getObject(entry.objectId))))
    const images = []
    for (const ref of payload.images) {
      const data = await decryptObject(
        unlocked.key, ref.objectId, "attachment",
        await getObject(ref.objectId))
      images.push({ id: ref.id, name: ref.name, type: ref.type,
        data: base64(data) })
    }
    notes.push({ ...payload, images })
  }
  const vault: Vault = {
    schemaVersion: 1, id: manifest.vaultId, notes
  }
  const session: Session = {
    key: unlocked.key, vault,
    envelope: { ...unlocked.envelope, revision: manifest.generation },
    v2: {
      manifestId: head.manifestId, generation: manifest.generation,
      noteObjects: Object.fromEntries(manifest.notes.map(n =>
        [n.id, { objectId: n.objectId, hash: n.hash }])),
      attachments: manifest.attachments
    }
  }
  if (recoveryMode) {
    // Новый пароль: обновляем заголовок с новыми обёртками ключа.
    await putObject(HEADER_ID, "header",
      enc.encode(JSON.stringify(unlocked.envelope))).catch(() => {})
  }
  return session
}

export async function importV1ToV2(
  imported: Envelope, secret: string
): Promise<Session> {
  const unlocked = await unlockVault(imported, secret)
  const head = await getHead2()
  await putObject(HEADER_ID, "header",
    enc.encode(JSON.stringify(unlocked.envelope))).catch(() => {})
  const session: Session = {
    ...unlocked,
    v2: { manifestId: head.manifestId,
      generation: head.generation ?? 0,
      noteObjects: {}, attachments: {} }
  }
  return persistV2(session, unlocked.vault)
}

export async function publishNew(session: Session): Promise<Session> {
  await putObject(HEADER_ID, "header",
    enc.encode(JSON.stringify(session.envelope)))
  return persistV2(session, session.vault)
}
