import {
  base64, bytes64, createVault, unlockVault,
  type Envelope, type Session, type V2State
} from "./crypto"
import {
  noteSchema, vaultSchema,
  type ImageData, type Note, type Vault
} from "./models"
import {
  getHead2, getObject, putObject, publishHead
} from "./cloud-client"
import { createThumbnailSafe } from "./thumbnails"
import { base64PayloadBytes } from "./storage-usage"

const enc = new TextEncoder()
const dec = new TextDecoder()
const HEADER_ID = "header"

interface Manifest {
  schemaVersion: 2
  vaultId: string
  generation: number
  notes: { id: string; objectId: string; hash: string }[]
  attachments: Record<string, string>
  // 0.1.6: опционально, манифесты 0.1.5 без thumbs открываются как есть.
  thumbs?: Record<string, string>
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

function refOf(
  objectId: string | undefined,
  hash: string | undefined
): string | undefined {
  return objectId && hash ? objectId + ":" + hash : undefined
}

// Загрузка одного зашифрованного объекта вложения/миниатюры.
// Если данных в памяти нет (ленивая картинка), существующая ссылка
// сохраняется как есть: объект уже в облаке, перекачивать нечего.
async function uploadAttachment(
  session: Session,
  data: string | undefined,
  existing: string | undefined,
  refId: string | undefined
): Promise<{ ref: string; objectId: string; hash: string }> {
  if (!data) {
    if (existing && (!refId || existing.split(":")[0] === refId)) {
      return {
        ref: existing,
        objectId: existing.split(":")[0],
        hash: existing.split(":").slice(1).join(":")
      }
    }
    if (refId) {
      // Ссылка есть, хэш неизвестен (старый манифест): сохраняем
      // ссылку, а не теряем вложение.
      return { ref: refId + ":unknown", objectId: refId, hash: "unknown" }
    }
    throw new Error("Потеряна ссылка на вложение.")
  }

  const hash = await hashText(data)
  if (existing && existing.endsWith(":" + hash)) {
    return {
      ref: existing,
      objectId: existing.split(":")[0],
      hash
    }
  }

  const objectId = crypto.randomUUID()
  const cipher = await encryptObject(
    session.key, objectId, "attachment", bytes64(data))
  await putObject(objectId, "attachment", cipher)
  return { ref: objectId + ":" + hash, objectId, hash }
}

function notePayload(note: Note) {
  return {
    ...note,
    images: note.images.map(image => ({
      id: image.id,
      name: image.name,
      type: image.type,
      objectId: image.objectId,
      thumbObjectId: image.thumbObjectId,
      thumbType: image.thumbType,
      size: image.size,
      hash: image.hash,
      thumbHash: image.thumbHash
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
  session: Session, input: Vault
): Promise<Session> {
  // Копия через схему: входное хранилище вызывающего не мутируем,
  // а возвращаем сессию с актуальными ссылками на объекты.
  const vault = vaultSchema.parse(input)
  const state: V2State = session.v2 ?? {
    manifestId: null, generation: 0, noteObjects: {}, attachments: {}
  }

  const previousImages = new Map<string, ImageData>()
  for (const note of session.vault.notes) {
    for (const image of note.images) {
      previousImages.set(image.id, image)
    }
  }

  // Карты пересобираем только из текущих картинок: удалённые
  // изображения не должны вечно удерживать объекты в манифесте.
  const attachments: Record<string, string> = {}
  const thumbs: Record<string, string> = {}
  const noteObjects: V2State["noteObjects"] = {}

  for (const note of vault.notes) {
    for (const image of note.images) {
      const previous = previousImages.get(image.id)

      const attachment = await uploadAttachment(
        session,
        image.data,
        state.attachments[image.id] ??
          refOf(image.objectId, image.hash) ??
          refOf(previous?.objectId, previous?.hash),
        image.objectId ?? previous?.objectId
      )
      const previousObjectId = image.objectId ?? previous?.objectId
      const attachmentChanged = Boolean(
        previousObjectId && attachment.objectId !== previousObjectId
      )

      attachments[image.id] = attachment.ref
      image.objectId = attachment.objectId
      if (attachment.hash !== "unknown") image.hash = attachment.hash
      if (image.data) {
        image.size = base64PayloadBytes(image.data)
      } else if (image.size === undefined) {
        image.size = previous?.size
      }

      // Миниатюру переносим из предыдущей сессии, если редактор
      // прислал картинку без неё, а оригинал не менялся.
      if (!image.thumb && previous?.thumb && !attachmentChanged) {
        image.thumb = previous.thumb
        image.thumbObjectId ??= previous.thumbObjectId
        image.thumbHash ??= previous.thumbHash
      }

      if (image.data && (!image.thumb || attachmentChanged)) {
        const thumb = await createThumbnailSafe(image)
        if (thumb) {
          image.thumb = thumb
          image.thumbType = "image/webp"
        } else if (attachmentChanged) {
          // Старая миниатюра больше не соответствует оригиналу.
          image.thumb = undefined
          image.thumbObjectId = undefined
          image.thumbHash = undefined
          image.thumbType = undefined
        }
      }

      if (image.thumb || image.thumbObjectId) {
        const thumb = await uploadAttachment(
          session,
          image.thumb,
          refOf(image.thumbObjectId, image.thumbHash) ??
            refOf(previous?.thumbObjectId, previous?.thumbHash),
          image.thumbObjectId ?? previous?.thumbObjectId
        )
        thumbs[image.id] = thumb.ref
        image.thumbObjectId = thumb.objectId
        if (thumb.hash !== "unknown") image.thumbHash = thumb.hash
        image.thumbType = "image/webp"
      }
    }

    const payload = JSON.stringify(notePayload(note))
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
    attachments,
    thumbs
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
  if (
    manifest.schemaVersion !== 2 ||
    !Array.isArray(manifest.notes) ||
    typeof manifest.attachments !== "object" ||
    manifest.attachments === null
  ) {
    throw new Error("Некорректный манифест облачного хранилища.")
  }

  // Ленивая загрузка: манифест, заметки и миниатюры. Полные
  // вложения скачает attachment-cache по требованию.
  const notes: Note[] = await Promise.all(
    manifest.notes.map(async entry => {
      const payload = JSON.parse(dec.decode(await decryptObject(
        unlocked.key, entry.objectId, "note",
        await getObject(entry.objectId))))
      const note = noteSchema.parse(payload)

      await Promise.all(note.images.map(async image => {
        const attachmentRef = manifest.attachments[image.id]
        image.objectId ??= attachmentRef?.split(":")[0]
        if (!image.hash && attachmentRef) {
          const hash = attachmentRef.split(":").slice(1).join(":")
          if (hash && hash !== "unknown") image.hash = hash
        }
        // Полный размер из payload не удерживаем, даже если
        // старая версия зачем-то его туда положила.
        image.data = undefined

        const thumbRef = manifest.thumbs?.[image.id]
        image.thumbObjectId ??= thumbRef?.split(":")[0]
        if (!image.thumbHash && thumbRef) {
          const hash = thumbRef.split(":").slice(1).join(":")
          if (hash && hash !== "unknown") image.thumbHash = hash
        }

        if (image.thumbObjectId) {
          try {
            const bytes = await decryptObject(
              unlocked.key, image.thumbObjectId, "attachment",
              await getObject(image.thumbObjectId))
            image.thumb = base64(bytes)
            image.thumbType = "image/webp"
          } catch {
            // Битая/отсутствующая миниатюра не должна мешать
            // открыть хранилище: покажем плейсхолдер, а ссылка
            // сбросится, чтобы миниатюра пересоздалась позже.
            image.thumb = undefined
            image.thumbObjectId = undefined
            image.thumbHash = undefined
            image.thumbType = undefined
          }
        }
      }))

      return note
    })
  )

  const vault: Vault = vaultSchema.parse({
    schemaVersion: 1, id: manifest.vaultId, notes
  })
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
