import { metaOf } from "./merge-meta"
import { chunking, joinManifest, splitManifest } from "./manifest-chunks"
import {
  base64, bytes64, createVault, envelopeSchema, sealHeader, unlockVault,
  unwrapVaultKey,
  type Envelope, type Session, type V2State
} from "./crypto"
import {
  MAX_NOTES, noteSchema, noteTitle, vaultSchema,
  type ImageData, type Note, type Vault
} from "./models"
import {
  CloudError, checkObjectsExist, checkObjectsExistStrict, getHead2,
  getObject, putObject, publishHead, publishRekey
} from "./cloud-client"
import {
  deleteCachedObject, getCachedObjects, putCachedObject
} from "./object-cache"
import {
  checkNoRollback, clearRollbackWatermark, hydrateRollbackWatermark,
  recordWatermark
} from "./rollback-guard"
import { logDiag } from "./diag-log"
import {
  checkManifest, chunkedRootSchema, manifestPartSchema, manifestSchema
} from "./manifest-schema"
import { createThumbnailSafe } from "./thumbnails"
import { base64PayloadBytes } from "./storage-usage"
import type { FolderMeta } from "./organization/folder-ops"
import {
  SETTLE_MS, countDamagedVersions, nextHistory, sanitizeHistory,
  takeCheckpoint,
  type VersionEntry
} from "./history"
import {
  HEADER_ID, dec, decodeManifestBytes, decryptObject, deriveObjectId,
  enc, encodeManifestBytes, encryptObject, hashText, padNoteJsonBytes,
  refOf, type Manifest
} from "./vault-v2-codec"
export {
  decodeManifestBytes, decryptObject, deriveObjectId, encodeManifestBytes,
  encryptObject, padNoteJsonBytes
} from "./vault-v2-codec"

// Битые байты в кэше не должны давать вечную ошибку: при сбое
// расшифровки один раз перечитываем объект из облака.
async function decryptCached(key: CryptoKey, id: string, kind: string) {
  const bytes = await getObject(id)
  try {
    return await decryptObject(key, id, kind, bytes)
  } catch (error) {
    await deleteCachedObject(id).catch(() => {})
    const fresh = await getObject(id).catch(() => null)
    if (!fresh) throw error
    return decryptObject(key, id, kind, fresh)
  }
}

// Загрузка одного зашифрованного объекта вложения/миниатюры.
// Если данных в памяти нет (ленивая картинка), существующая ссылка
// сохраняется как есть: объект уже в облаке, перекачивать нечего.
async function uploadAttachment(
  session: Session,
  data: string | undefined,
  existing: string | undefined,
  refId: string | undefined,
  domain: "attachment" | "thumb" = "attachment",
  presentRemote?: ReadonlySet<string>,
  // Только проверенные и не найденные id. «Не проверяли» сюда не
  // входит: предпроверка кандидатов не должна считать базовые
  // ссылки удалёнными (регрессия 1.0.1).
  missingRemote?: ReadonlySet<string>,
  // Человеческое имя для ошибки битой ссылки: заметка и вложение.
  label?: string
): Promise<{ ref: string; objectId: string; hash: string }> {
  if (!data) {
    // Ссылка вне базового манифеста проверена через /objects/exists
    // вызывающим: отсутствующий объект — честная ошибка, а не
    // публикация битой ссылки на удалённое вложение.
    if (refId && missingRemote?.has(refId)) {
      throw new Error(
        "Вложение отсутствует в облаке" +
        (label ? ": " + label : "") +
        " (возможно, удалено и собрано как мусор на другом " +
        "устройстве). Уберите это вложение из заметки и сохраните " +
        "снова — остальные заметки и вложения не пострадали. " +
        "Публикация остановлена, чтобы не оставить битую ссылку.")
    }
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
  if (existing && existing.endsWith(":" + hash) &&
      !missingRemote?.has(existing.split(":")[0])) {
    return {
      ref: existing,
      objectId: existing.split(":")[0],
      hash
    }
  }

  const raw = bytes64(data)
  const objectId = await deriveObjectId(session.key, domain, raw)
  if (presentRemote?.has(objectId)) {
    return { ref: objectId + ":" + hash, objectId, hash }
  }
  const cipher = await encryptObject(
    session.key, objectId, "attachment", raw)
  await putObject(objectId, "attachment", cipher, true)
  void putCachedObject(objectId, cipher)
  return { ref: objectId + ":" + hash, objectId, hash }
}

function notePayload(note: Note) {
  return {
    ...note,
    images: note.images.map(image => ({
      id: image.id,
      ocr: image.ocr,
      name: image.name,
      type: image.type,
      objectId: image.objectId,
      thumbObjectId: image.thumbObjectId,
      thumbType: image.thumbType,
      size: image.size,
      hash: image.hash,
      thumbHash: image.thumbHash
    })),
    ...(note.files?.length
      ? {
          files: note.files.map(file => ({
            id: file.id,
            name: file.name,
            type: file.type,
            size: file.size,
            objectId: file.objectId,
            hash: file.hash
          }))
        }
      : {})
  }
}

// Хэш payload заметки ровно в том виде, в каком persistV2 пишет
// его в манифест. Нужен трёхстороннему слиянию: локальная заметка
// сравнивается с base и remote по хэшу, а не по времени.
//
// Заметки в приложении неизменяемы (patch создаёт новый объект),
// поэтому хэш кэшируется по идентичности объекта: при удалении
// одной заметки остальные 1 768 не сериализуются заново. Прежний
// кэш по id удерживал payload-строку каждой заметки в памяти
// (~размер всего хранилища) и при этом всё равно платил
// сериализацию; identity-кэш не удерживает ничего лишнего.
const identityHash = new WeakMap<Note, string>()

export async function notePayloadHash(note: Note): Promise<string> {
  const known = identityHash.get(note)
  if (known) return known
  const hash = await hashText(JSON.stringify(notePayload(note)))
  identityHash.set(note, hash)
  return hash
}

// Все вложения заметки уже лежат в облаке ровно под теми ссылками,
// что записаны в ней, и несохранённых байтов в памяти нет. Второе
// важно: data в payload не входит, поэтому по одному хэшу заметки
// не видно, что картинку перерисовали.
function storedAsIs(note: Note, state: V2State): boolean {
  // Ссылка старого манифеста без хэша тоже «уже в облаке»: иначе такая
  // заметка клонировалась при каждом сохранении и карточка мигала.
  const same = (objectId?: string, hash?: string, ref?: string) =>
    Boolean(objectId && ref &&
      (ref === objectId + ":unknown" ||
        (hash && ref === objectId + ":" + hash)))
  return note.images.every(image =>
    !image.data &&
    same(image.objectId, image.hash, state.attachments[image.id]) &&
    (image.thumb || image.thumbObjectId
      ? Boolean(image.thumbObjectId)
      : true)
  ) && (note.files ?? []).every(file =>
    !file.data &&
    same(file.objectId, file.hash, state.attachments[file.id]))
}

export const HEADER_CHANGED_MESSAGE =
  "Заголовок хранилища изменён на другом устройстве. " +
  "Перезайдите в хранилище и повторите."

export async function headerDigestOf(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as BufferSource))
  return Array.from(digest)
    .map(b => b.toString(16).padStart(2, "0")).join("")
}

export async function headerDigestOfEnvelope(
  envelope: Envelope
): Promise<string> {
  return headerDigestOf(enc.encode(JSON.stringify(envelope)))
}

// 1.0.15: заголовок с сервера валидируется схемой при загрузке, а
// не голым JSON.parse: битый или подменённый header (слабые
// параметры KDF, чужие обёртки, мусор вместо полей) отклоняется
// понятной ошибкой до попытки входа, а не падает где-то внутри
// unwrap или, хуже, принимается как есть.
function parseHeaderBytes(bytes: Uint8Array): Envelope {
  let raw: unknown
  try {
    raw = JSON.parse(dec.decode(bytes))
  } catch {
    throw new Error(
      "Некорректный заголовок хранилища на сервере: не читается как " +
      "JSON. Хранилище не открыто, данные не тронуты; проверьте " +
      "целостность облака или восстановите копию.")
  }
  const parsed = envelopeSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(
      "Некорректный заголовок хранилища на сервере (поле " +
      (issue?.path.join(".") || "корень") +
      (issue?.message ? ": " + issue.message : "") +
      "). Хранилище не открыто, данные не тронуты; проверьте " +
      "целостность облака или восстановите копию.")
  }
  return parsed.data
}

// 1.0.7: заголовок вместе с хэшем его серверных байтов. Хэш
// фиксируется при загрузке и живёт в сессии: CAS перезаписи
// отправляет именно его (см. Session.headerDigest).
export async function loadHeaderWithDigest(): Promise<
  { header: Envelope; digest: string } | null
> {
  const head = await getHead2()
  if (!head.exists) return null
  const bytes = await getObject(HEADER_ID)
  return {
    header: parseHeaderBytes(bytes),
    digest: await headerDigestOf(bytes)
  }
}

export async function loadHeader(): Promise<Envelope | null> {
  return (await loadHeaderWithDigest())?.header ?? null
}

// Ожидаемый хэш для CAS, когда сессия открыта без загрузки
// заголовка (fast snapshot старого формата): серверный заголовок
// сверяется с envelope сессии по полям обёрток. Совпал — его хэш
// и есть виденный сессией; разошёлся — другое устройство успело
// сменить пароль, перезапись запрещена, а не молча поверх.
async function verifiedHeaderDigest(
  sessionEnvelope: Envelope
): Promise<string> {
  let bytes: Uint8Array
  try {
    bytes = await getObject(HEADER_ID)
  } catch (error) {
    if (error instanceof CloudError && error.status === 404)
      throw new Error(HEADER_CHANGED_MESSAGE)
    throw error
  }
  const server = parseHeaderBytes(bytes)
  const sameWrap = server.vaultId === sessionEnvelope.vaultId &&
    server.kdf === sessionEnvelope.kdf &&
    server.iterations === sessionEnvelope.iterations &&
    JSON.stringify(server.argon2 ?? null) ===
      JSON.stringify(sessionEnvelope.argon2 ?? null) &&
    server.salt === sessionEnvelope.salt &&
    JSON.stringify(server.passwordBox) ===
      JSON.stringify(sessionEnvelope.passwordBox) &&
    JSON.stringify(server.recoveryBox) ===
      JSON.stringify(sessionEnvelope.recoveryBox)
  if (!sameWrap) throw new Error(HEADER_CHANGED_MESSAGE)
  return headerDigestOf(bytes)
}

// 1.0.9: хэш заголовка сессии для CAS полной ротации. Нет хэша
// загрузки — серверный заголовок сверяется по обёрткам, расхождение
// останавливает ротацию до перешифровки, а не после.
export async function resolveHeaderDigest(
  session: Session
): Promise<string> {
  return session.headerDigest ??
    await verifiedHeaderDigest(session.envelope)
}

async function putHeaderCas(
  bytes: Uint8Array, expectedDigest: string
): Promise<void> {
  try {
    await putObject(HEADER_ID, "header", bytes, false, expectedDigest)
  } catch (error) {
    if (error instanceof CloudError && error.status === 409)
      throw new Error(HEADER_CHANGED_MESSAGE)
    throw error
  }
}

// 1.0.15: проверка referenced-объектов перед publish (аудит P1-2).
// Неизменившиеся корзины манифеста и неизменённые заметки/вложения
// не перезаливаются при сохранении; если объект за это время стёрли
// (ручная GC другого устройства, частичное восстановление), publish
// раньше публиковал ссылку в никуда — хранилище переставало
// открываться везде. Теперь перед publish объекты сверяются с
// сервером (exists пачками по 500), отсутствующие перезаливаются из
// локальных данных, а невосстановимые останавливают публикацию
// понятной ошибкой вместо битой ссылки.
interface ReferencedObject {
  id: string
  // Человеческое имя для ошибки: что именно отсутствует.
  label: string
  // Перезаливка из локальных данных; нет — восстановить нечем
  // (байтов вложения в памяти нет).
  repair?: () => Promise<void>
}

async function verifyReferencedBeforePublish(
  items: ReferencedObject[]
): Promise<void> {
  // Сборки/моки без строгой проверки: проверить нечем, публикация
  // идёт как раньше. В проде функция всегда есть. Доступ к
  // отсутствующему экспорту мока бросает — поэтому try.
  try {
    if (typeof checkObjectsExistStrict !== "function") return
  } catch {
    return
  }
  const byId = new Map(items.map(item => [item.id, item]))
  const ids = [...byId.keys()]
  if (!ids.length) return

  const exists = async (check: string[]): Promise<Set<string> | null> => {
    try {
      return await checkObjectsExistStrict(check)
    } catch (error) {
      // Старый воркер без /objects/exists: проверки нет, но и
      // ломать сохранение из-за этого нельзя — публикация как
      // раньше, с записью в журнал. NO_ACCESS здесь недостижим в
      // проде (PUT перед этим уже упал бы), он для полноты.
      if (error instanceof CloudError &&
          (error.status === 404 || error.status === 501 ||
            error.code === "NO_ACCESS")) {
        logDiag("error",
          "Сервер не поддерживает проверку объектов перед " +
          "публикацией; сохранение без неё.")
        return null
      }
      // Сбой сети/сервера — не «объектов нет»: публикацию
      // останавливаем, повторное сохранение всё перезальёт.
      throw new Error(
        "Не удалось проверить объекты хранилища на сервере перед " +
        "публикацией, сохранение остановлено, чтобы не оставить " +
        "битых ссылок. Повторите сохранение. (" +
        (error instanceof Error ? error.message : String(error)) + ")")
    }
  }

  const present = await exists(ids)
  if (!present) return
  const missing = ids.filter(id => !present.has(id))
  if (!missing.length) return

  const unrepairable: ReferencedObject[] = []
  const repaired: string[] = []
  for (const id of missing) {
    const item = byId.get(id)!
    if (!item.repair) {
      unrepairable.push(item)
      continue
    }
    await item.repair()
    repaired.push(id)
  }
  if (unrepairable.length) {
    throw new Error(
      "Отсутствует в облаке и не восстанавливается с этого " +
      "устройства: " +
      unrepairable.slice(0, 3).map(item => item.label).join("; ") +
      (unrepairable.length > 3
        ? " и ещё " + (unrepairable.length - 3)
        : "") +
      ". Возможно, объект удалён и собран как мусор на другом " +
      "устройстве. Публикация остановлена, чтобы не оставить битую " +
      "ссылку: уберите это вложение из заметки или восстановите " +
      "хранилище из копии, затем сохраните снова. Остальные " +
      "заметки и вложения не пострадали.")
  }
  if (repaired.length) {
    logDiag("info",
      "Перед публикацией перезалито отсутствовавших объектов: " +
      repaired.length)
    // Перезаливка могла не лечь (гонка реестра/blob): без повторной
    // проверки publish снова сослался бы в никуда.
    const confirmed = await exists(repaired)
    if (confirmed) {
      const still = repaired.filter(id => !confirmed.has(id))
      if (still.length) {
        throw new Error(
          "Объекты хранилища не появились на сервере после " +
          "перезаливки (" +
          still.slice(0, 3)
            .map(id => byId.get(id)!.label).join("; ") +
          "). Публикация остановлена, чтобы не оставить битых " +
          "ссылок; повторите сохранение.")
      }
    }
  }
}

export async function persistV2(
  session: Session, input: Vault, deviceId?: string,
  publish: (...args: Parameters<typeof publishHead>) => Promise<unknown> =
    publishHead,
  onProgress?: (done: number, total: number) => void
): Promise<Session> {
  if (input.notes.length > MAX_NOTES)
    throw new Error(
      "Слишком много заметок: " + input.notes.length +
      " при пределе " + MAX_NOTES + ".")
  const state: V2State = session.v2 ?? {
    manifestId: null, generation: 0, noteObjects: {}, attachments: {}
  }

  // Метаданные хранилища валидируются схемой как раньше (с
  // дефолтами), а заметки — по одной. Untouched fast path: заметка,
  // чей хэш payload равен сохранённому в базе (а вложения уже в
  // облаке), была провалидирована при той записи, поэтому zod parse
  // пропускается и исходный объект переиспользуется как есть —
  // identity-кэши и memo карточек не сбрасываются.
  // Остальные заметки проходят noteSchema.parse (клон), и только
  // клоны мутируются ниже ссылками на объекты вложений: входное
  // хранилище вызывающего не меняется.
  const meta = vaultSchema.parse({ ...input, notes: [] })
  const outputNotes: Note[] = new Array(input.notes.length)
  const parsedAt: { index: number; note: Note }[] = []
  const untouched: Note[] = []
  await Promise.all(input.notes.map(async (note, index) => {
    const existing = state.noteObjects[note.id]
    if (existing && storedAsIs(note, state) &&
        existing.hash === await notePayloadHash(note)) {
      outputNotes[index] = note
      untouched.push(note)
    } else {
      const parsed = noteSchema.parse(note)
      outputNotes[index] = parsed
      parsedAt.push({ index, note: parsed })
    }
  }))
  parsedAt.sort((a, b) => a.index - b.index)
  const toProcess = parsedAt.map(entry => entry.note)
  const vault: Vault = { ...meta, notes: outputNotes }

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
  // Байты вложений, которые есть в памяти в этом сохранении: если
  // проверка перед publish найдёт объект отсутствующим, его можно
  // перезалить, а не останавливать публикацию. Файлы ниже теряют
  // data после заливки, поэтому карта собирается по ходу.
  const repairBytes = new Map<string, string>()

  const history: Record<string, VersionEntry[]> = {}
  const historyNow = Date.now()

  // Пакетная предпроверка Keyed-CAS ID для вложений (картинки, миниатюры, файлы),
  // когда загружается >= 4 новых вложений (например, импорт Keep или повтор после обрыва).
  const attachCandidates: string[] = []
  for (const note of toProcess) {
    for (const image of note.images) {
      if (image.data) {
        attachCandidates.push(
          await deriveObjectId(session.key, "attachment", bytes64(image.data))
        )
      }
      if (image.thumb) {
        attachCandidates.push(
          await deriveObjectId(session.key, "thumb", bytes64(image.thumb))
        )
      }
    }
    for (const file of note.files ?? []) {
      if (file.data) {
        attachCandidates.push(
          await deriveObjectId(session.key, "attachment", bytes64(file.data))
        )
      }
    }
  }
  // Ссылки на вложения, которых нет в базовом манифесте (офлайн-
  // правка заметки, удалённой навсегда на другом устройстве, с
  // последующей сборкой мусора): байтов в памяти может не быть, а
  // объект уже стёрт. Проверяем существование одним пакетным
  // запросом; отсутствующий объект остановит публикацию честной
  // ошибкой в uploadAttachment вместо битой ссылки в манифесте.
  const baseRefs = new Set(
    [...Object.values(state.attachments), ...Object.values((state as { thumbs?: Record<string, string> }).thumbs ?? {})]
      .map(ref => ref.split(":")[0]))
  const foreignRefs: string[] = []
  for (const note of toProcess) {
    for (const image of note.images) {
      if (!image.data && image.objectId && !baseRefs.has(image.objectId)) {
        foreignRefs.push(image.objectId)
      }
      if (!image.thumb && image.thumbObjectId &&
          !baseRefs.has(image.thumbObjectId)) {
        foreignRefs.push(image.thumbObjectId)
      }
    }
    for (const file of note.files ?? []) {
      if (!file.data && file.objectId && !baseRefs.has(file.objectId)) {
        foreignRefs.push(file.objectId)
      }
    }
  }
  const presentAttachments =
    attachCandidates.length >= 4 || foreignRefs.length
      ? await checkObjectsExist([...attachCandidates, ...foreignRefs])
      : undefined
  const missingAttachments = new Set(
    foreignRefs.filter(id => !presentAttachments?.has(id)))

  // Ссылки нетронутых заметок переносятся без обращения к байтам.
  for (const note of untouched) {
    for (const image of note.images) {
      attachments[image.id] = state.attachments[image.id]
      if (image.thumbObjectId) {
        thumbs[image.id] =
          image.thumbObjectId + ":" + (image.thumbHash ?? "unknown")
      }
    }
    for (const file of note.files ?? []) {
      attachments[file.id] = state.attachments[file.id]
    }
  }

  const progressTotal = toProcess.reduce(
    (sum, n) => sum + 1 + n.images.length + (n.files?.length ?? 0), 0)
  let progressDone = 0
  const step = () => onProgress?.(++progressDone, progressTotal)

  // Вложения обрабатываются только у распарсенных клонов.
  for (const note of toProcess) {
    for (const image of note.images) {
      const previous = previousImages.get(image.id)

      const attachment = await uploadAttachment(
        session,
        image.data,
        state.attachments[image.id] ??
          refOf(image.objectId, image.hash) ??
          refOf(previous?.objectId, previous?.hash),
        image.objectId ?? previous?.objectId,
        "attachment",
        presentAttachments,
        missingAttachments,
        "заметка «" + noteTitle(note) + "», картинка «" + image.name + "»"
      )
      const previousObjectId = image.objectId ?? previous?.objectId
      const attachmentChanged = Boolean(
        previousObjectId && attachment.objectId !== previousObjectId
      )

      attachments[image.id] = attachment.ref
      image.objectId = attachment.objectId
      if (image.data) repairBytes.set(attachment.objectId, image.data)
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

      if (image.data && ((!image.thumb && !image.thumbObjectId) || attachmentChanged)) {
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
          image.thumbObjectId ?? previous?.thumbObjectId,
          "thumb",
          presentAttachments,
          missingAttachments,
          "заметка «" + noteTitle(note) + "», миниатюра «" + image.name + "»"
        )
        thumbs[image.id] = thumb.ref
        image.thumbObjectId = thumb.objectId
        if (image.thumb) repairBytes.set(thumb.objectId, image.thumb)
        if (thumb.hash !== "unknown") image.thumbHash = thumb.hash
        image.thumbType = "image/webp"
      }
      step()
    }

    for (const file of note.files ?? []) {
      const attachment = await uploadAttachment(
        session,
        file.data,
        state.attachments[file.id] ?? refOf(file.objectId, file.hash),
        file.objectId,
        "attachment",
        presentAttachments,
        missingAttachments,
        "заметка «" + noteTitle(note) + "», файл «" + file.name + "»"
      )
      attachments[file.id] = attachment.ref
      file.objectId = attachment.objectId
      if (file.data) repairBytes.set(attachment.objectId, file.data)
      if (attachment.hash !== "unknown") file.hash = attachment.hash
      file.data = undefined
      step()
    }
  }

  // Подготавливаем детерминированные Keyed-CAS ID для изменённых заметок.
  // При массовой заливке (>= 4 заметок) одним SQL-запросом /objects/exists
  // отсекаем всё, что уже лежит в облаке — 0 дублей при обрывах и повторных попытках.
  type PendingNote = {
    note: Note
    payloadBytes: Uint8Array
    hash: string
    objectId: string
  }
  const pendingNotes: PendingNote[] = []
  for (const note of vault.notes) {
    // Хэш по identity: untouched заметки и распарсенные клоны
    // после этого вызова кэшированы, payload сериализуется только
    // для действительно изменённых заметок ниже.
    const hash = await notePayloadHash(note)
    const existing = state.noteObjects[note.id]
    if (state.history?.[note.id]) history[note.id] = state.history[note.id]
    if (existing && existing.hash === hash) {
      noteObjects[note.id] = existing
      continue
    }

    // Прежняя версия заметки становится кандидатом в историю.
    if (existing) {
      const force = takeCheckpoint(note.id)
      const list = nextHistory(history[note.id], {
        objectId: existing.objectId,
        hash: existing.hash,
        at: existing.at ?? historyNow - SETTLE_MS,
        persistedAt: existing.persistedAt,
        refs: existing.refs ?? []
      }, historyNow, force)
      if (list.length) history[note.id] = list
    }

    const payloadBytes = enc.encode(JSON.stringify(notePayload(note)))
    const objectId = await deriveObjectId(session.key, "note", payloadBytes)
    pendingNotes.push({ note, payloadBytes, hash, objectId })
  }

  const alreadyInCloud = pendingNotes.length >= 4
    ? await checkObjectsExist(pendingNotes.map(p => p.objectId))
    : new Set<string>()

  // Заметки заливаем пулом: строго по одной 1752 объекта после
  // импорта Keep — это тысячи последовательных PUT в KV+Koofr.
  let nextNote = 0
  const uploadNote = async () => {
    while (nextNote < pendingNotes.length) {
      const { note, payloadBytes, hash, objectId } = pendingNotes[nextNote++]
      if (!alreadyInCloud.has(objectId)) {
        const cipher = await encryptObject(
          session.key, objectId, "note", padNoteJsonBytes(payloadBytes))
        await putObject(objectId, "note", cipher, true)
        void putCachedObject(objectId, cipher)
      }
      noteObjects[note.id] = {
        objectId, hash, at: note.updated, persistedAt: historyNow,
        refs: [
          ...note.images.flatMap(image =>
            [image.objectId, image.thumbObjectId]
              .filter((id): id is string => Boolean(id))),
          ...(note.files ?? [])
            .map(f => f.objectId)
            .filter((id): id is string => Boolean(id))
        ]
      }
      step()
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(8, pendingNotes.length) }, uploadNote))

  const ownIds = new Set(vault.notes.map(n => n.id))
  const damaged = (state.damaged ?? []).filter(d => !ownIds.has(d.entry.id))
  for (const item of damaged) {
    Object.assign(attachments, item.attachments)
    Object.assign(thumbs, item.thumbs)
    const versions = state.history?.[item.entry.id]
    if (versions) history[item.entry.id] = versions
  }
  const generation = state.generation + 1
  const manifest: Manifest = {
    schemaVersion: 2, vaultId: vault.id, generation,
    notes: vault.notes.map(n => ({
      id: n.id, objectId: noteObjects[n.id].objectId,
      hash: noteObjects[n.id].hash,
      at: noteObjects[n.id].at,
      persistedAt: noteObjects[n.id].persistedAt,
      refs: noteObjects[n.id].refs
    })).concat(damaged.map(d => d.entry as never)),
    attachments,
    thumbs,
    ...(Object.keys(history).length ? { history } : {}),
    ...(vault.folders.length ? { folders: vault.folders } : {}),
    ...(vault.inboxKey ? { inboxKey: vault.inboxKey } : {}),
    ...(vault.widgetKey ? { widgetKey: vault.widgetKey } : {}),
    ...(vault.widgetCommands?.length
      ? { widgetCommands: vault.widgetCommands.slice(-200) } : {}),
    ...(vault.searches?.length ? { searches: vault.searches } : {}),
    ...(vault.sectionPrefs ? { sectionPrefs: vault.sectionPrefs } : {}),
    ...(deviceId ? { deviceId } : {})
  }
  const manifestId = crypto.randomUUID()
  let stored: unknown = manifest
  let chunks: string[] | undefined
  const chunkParts: { id: string; part: unknown }[] = []
  // Тип "note": объекты типа "manifest" воркер вычищает как старые.
  const putChunk = async (id: string, part: unknown) =>
    putObject(id, "note", await encryptObject(
      session.key, id, "manifest", await encodeManifestBytes(part)), true)
  if (state.chunks?.length || vault.notes.length >= chunking.minNotes) {
    const { root, parts } = splitManifest(manifest)
    chunks = []
    for (const part of parts) {
      const id = await deriveObjectId(
        session.key, "note", enc.encode("chunk:" + JSON.stringify(part)))
      chunkParts.push({ id, part })
      if (!state.chunks?.includes(id)) await putChunk(id, part)
      chunks.push(id)
    }
    stored = { ...root, chunks }
  }
  const manifestCipher = await encryptObject(
    session.key, manifestId, "manifest",
    await encodeManifestBytes(stored))
  await putObject(manifestId, "manifest", manifestCipher)

  // 1.0.15: перед publish сверяем с сервером объекты, на которые
  // сошлётся новый манифест. Корзины и сам манифест — всегда: их
  // потеря означает «хранилище не открывается нигде». Заметки и
  // вложения добавляем, пока всё влезает в одну пачку exists
  // (500 id, один запрос): на большом хранилище проверять тысячи
  // объектов при каждом автосейве — лишние запросы и D1-квота, а
  // потеря одной заметки и так деградирует в damaged при открытии,
  // а не роняет всё. Повреждённые записи (damaged) не проверяем:
  // их объектов уже нет, ссылки сохраняются намеренно.
  const referenced: ReferencedObject[] = [
    {
      id: manifestId,
      label: "манифест хранилища",
      repair: async () =>
        putObject(manifestId, "manifest", manifestCipher)
    },
    ...chunkParts.map(({ id, part }) => ({
      id,
      label: "корзина манифеста",
      repair: () => putChunk(id, part)
    }))
  ]
  const dataByObjectId = new Map(repairBytes)
  for (const note of vault.notes) {
    for (const image of note.images) {
      if (image.data && image.objectId)
        dataByObjectId.set(image.objectId, image.data)
      if (image.thumb && image.thumbObjectId)
        dataByObjectId.set(image.thumbObjectId, image.thumb)
    }
    for (const file of note.files ?? []) {
      if (file.data && file.objectId)
        dataByObjectId.set(file.objectId, file.data)
    }
  }
  const attachmentRepair = (objectId: string) => {
    const data = dataByObjectId.get(objectId)
    if (!data) return undefined
    return async () => {
      const cipher = await encryptObject(
        session.key, objectId, "attachment", bytes64(data))
      await putObject(objectId, "attachment", cipher, true)
      void putCachedObject(objectId, cipher)
    }
  }
  const extra: ReferencedObject[] = []
  for (const note of vault.notes) {
    const entry = noteObjects[note.id]
    extra.push({
      id: entry.objectId,
      label: "заметка «" + noteTitle(note) + "»",
      repair: async () => {
        const cipher = await encryptObject(
          session.key, entry.objectId, "note",
          padNoteJsonBytes(
            enc.encode(JSON.stringify(notePayload(note)))))
        await putObject(entry.objectId, "note", cipher, true)
        void putCachedObject(entry.objectId, cipher)
      }
    })
    for (const image of note.images) {
      if (image.objectId) {
        extra.push({
          id: image.objectId,
          label: "картинка «" + image.name + "» заметки «" +
            noteTitle(note) + "»",
          repair: attachmentRepair(image.objectId)
        })
      }
      if (image.thumbObjectId) {
        extra.push({
          id: image.thumbObjectId,
          label: "миниатюра «" + image.name + "» заметки «" +
            noteTitle(note) + "»",
          repair: attachmentRepair(image.thumbObjectId)
        })
      }
    }
    for (const file of note.files ?? []) {
      if (file.objectId) {
        extra.push({
          id: file.objectId,
          label: "файл «" + file.name + "» заметки «" +
            noteTitle(note) + "»",
          repair: attachmentRepair(file.objectId)
        })
      }
    }
  }
  if (referenced.length + extra.length <= 500) {
    referenced.push(...extra)
  }
  await verifyReferencedBeforePublish(referenced)

  await publish(state.manifestId, manifestId, generation)
  recordWatermark(vault.id, generation, manifestId)
  return {
    key: session.key, vault,
    headerDigest: session.headerDigest,
    envelope: { ...session.envelope, revision: generation },
    v2: { manifestId, generation, noteObjects, attachments, history, damaged, chunks, meta: metaOf(vault) }
  }
}

// Расшифровать одну прежнюю версию заметки из истории.
export async function loadNoteVersion(
  session: Session, entry: VersionEntry
): Promise<Note> {
  return loadNoteObject(session.key, entry.objectId)
}

export async function loadNoteObject(
  key: CryptoKey, objectId: string
): Promise<Note> {
  const plain = await decryptCached(key, objectId, "note")
  const note = noteSchema.parse(JSON.parse(dec.decode(plain)))
  // Полные картинки старой версии здесь не нужны.
  for (const image of note.images) image.data = undefined
  return note
}

// Перешифровать прежние версии заметок и их вложения новым ключом.
export async function reencryptHistory(
  old: Session, key: CryptoKey
): Promise<Record<string, VersionEntry[]>> {
  const moved = new Map<string, string>()
  const open = async (id: string, kind: string) =>
    decryptObject(old.key, id, kind, await getObject(id))
  const store = async (
    domain: "note" | "attachment" | "thumb", bytes: Uint8Array
  ) => {
    const kind = domain === "note" ? "note" : "attachment"
    const id = await deriveObjectId(key, domain, bytes)
    await putObject(id, kind, await encryptObject(
      key, id, kind, domain === "note" ? padNoteJsonBytes(bytes) : bytes), true)
    return id
  }
  const move = async (id: string, domain: "attachment" | "thumb") => {
    const next = moved.get(id) ?? await store(domain, await open(id, "attachment"))
    moved.set(id, next)
    return next
  }

  const result: Record<string, VersionEntry[]> = {}
  let skipped = 0
  for (const [noteId, list] of Object.entries(old.v2?.history ?? {})) {
    for (const entry of list) {
      try {
        const note = JSON.parse(dec.decode(await open(entry.objectId, "note")))
        const refs: string[] = []
        for (const image of note.images ?? []) {
          if (image.objectId) {
            refs.push(image.objectId = await move(image.objectId, "attachment"))
          }
          if (image.thumbObjectId) {
            refs.push(image.thumbObjectId = await move(image.thumbObjectId, "thumb"))
          }
        }
        for (const file of note.files ?? []) {
          if (file.objectId) {
            refs.push(file.objectId = await move(file.objectId, "attachment"))
          }
        }
        const payload = JSON.stringify(note)
        ;(result[noteId] ??= []).push({
          ...entry, refs, hash: await hashText(payload),
          objectId: await store("note", enc.encode(payload))
        })
      } catch (error) {
        // Уже повреждённую версию пропускаем, сбой сети прерывает смену ключа.
        if (error instanceof CloudError && error.status !== 404 &&
            error.code !== "OBJECT_MISSING" && error.code !== "INTEGRITY_ERROR") {
          throw error
        }
        skipped++
      }
    }
  }
  if (skipped) {
    logDiag("error",
      "Смена ключа: пропущено повреждённых версий истории: " + skipped)
  }
  return result
}

// Живёт, пока жив ключ: после блокировки освобождается вместе с ним.
// decrypted — расшифрованный текст по objectId, parsedNotes —
// готовая заметка по objectId: pullRemote каждые 30 с не должен
// перепарсивать все заметки ради одной чужой правки, а тот же
// объект заметки сохраняет identity-кэши хэша, задач и поиска.
// Оба кэша после успешной загрузки обрезаются до текущего
// манифеста, чтобы старые версии не копились в памяти вечно.
const decrypted = new WeakMap<CryptoKey, Map<string, string>>()
const parsedNotes = new WeakMap<CryptoKey, Map<string, Note>>()
const reportedManifest = new WeakMap<CryptoKey, string>()
// Деградировавшие мета-поля манифеста: один раз на манифест, как
// повреждённые версии истории выше по смыслу.
const reportedDegraded = new WeakMap<CryptoKey, string>()

// Можно ли переиспользовать распарсенную заметку при текущем
// манифесте: ссылки на вложения в манифесте не должны противоречить
// тем, что уже стоят в заметке, а полных данных в ней быть не
// должно (их мог подгрузить вызывающий в тот же объект).
function parsedNoteReusable(note: Note, manifest: Manifest): boolean {
  const refOk = (
    ref: string | undefined,
    objectId: string | undefined,
    hash: string | undefined
  ) => {
    if (!ref) return true
    const [refObjectId, ...rest] = ref.split(":")
    if (refObjectId !== objectId) return false
    const refHash = rest.join(":")
    return !refHash || refHash === "unknown" || !hash || refHash === hash
  }
  for (const image of note.images) {
    if (image.data) return false
    if (!refOk(manifest.attachments[image.id], image.objectId, image.hash))
      return false
    if (!refOk(
      manifest.thumbs?.[image.id], image.thumbObjectId, image.thumbHash))
      return false
  }
  for (const file of note.files ?? []) {
    if (file.data) return false
    if (!refOk(manifest.attachments[file.id], file.objectId, file.hash))
      return false
  }
  return true
}

export async function createV2(password: string) {
  const created = await createVault(password)
  const headerBytes = enc.encode(
    JSON.stringify(created.session.envelope))
  // Только если заголовка ещё нет: чужое хранилище не перезаписываем.
  await putHeaderCas(headerBytes, "none")
  const session = await persistV2(
    { ...created.session, headerDigest: await headerDigestOf(headerBytes) },
    created.session.vault)
  return { session, recovery: created.recovery }
}

export interface RemoteState {
  manifestId: string
  generation: number
  deviceId?: string
  vault: Vault
  state: V2State
  remoteHashes: Record<string, string>
}

// Скачать и расшифровать текущее удалённое состояние: манифест,
// заметки и миниатюры, без полных вложений. Используется и при
// разблокировке, и при слиянии после конфликта 409.

// 1.0.7: смена заголовка (пароль/обслуживание) с CAS по хэшу
// загрузки сессии. Раньше хэш скачивался прямо перед записью и
// CAS ничего не защищал: устройство со старым состоянием молча
// перезаписывало смену пароля с другого устройства.
export async function updateHeaderV2(
  session: Session, envelope: Envelope
): Promise<{ envelope: Envelope; headerDigest: string }> {
  const expected = session.headerDigest ??
    await verifiedHeaderDigest(session.envelope)
  const sealed = await sealHeader(session.key, envelope)
  const bytes = enc.encode(JSON.stringify(sealed))
  await putHeaderCas(bytes, expected)
  return { envelope: sealed, headerDigest: await headerDigestOf(bytes) }
}

export async function loadRemoteState(
  key: CryptoKey,
  // vaultId заголовка, с которым открывают хранилище (openV2/
  // openV2WithKey). Без него сверка с header невозможна — вызывающие
  // без заголовка (pull/слияние) должны передавать vaultId своей
  // сессии.
  headerVaultId?: string
): Promise<RemoteState> {
  const head = await getHead2()
  if (!head.exists || !head.manifestId)
    throw new Error("Облачное хранилище не найдено.")
  const read = async (id: string) => await decodeManifestBytes(
    await decryptCached(key, id, "manifest"))
  const root = await read(head.manifestId)
  let chunks: string[] | undefined
  let joined: unknown = root
  if ((root as { schemaVersion?: unknown } | null)?.schemaVersion === 3) {
    const chunked = checkManifest<{ chunks: string[] }>(
      chunkedRootSchema, root, "корень")
    chunks = chunked.chunks
    const parts = await Promise.all(chunks.map(async id =>
      checkManifest<Parameters<typeof joinManifest>[1][number]>(
        manifestPartSchema, await read(id), "часть")))
    joined = joinManifest(chunked, parts)
  }
  const manifest = checkManifest<Manifest>(manifestSchema, joined, "содержимое")
  // Предел проверяем до скачивания заметок, а не схемой в конце:
  // повреждённый или чужой манифест не должен тянуть за собой
  // десятки тысяч объектов.
  if (manifest.notes.length > MAX_NOTES)
    throw new Error(
      "В манифесте слишком много заметок: " + manifest.notes.length +
      " при пределе " + MAX_NOTES + ".")
  // 1.0.15: сверка головы, манифеста и заголовка. Частичное
  // восстановление (заголовок/голова/манифест из разных копий)
  // раньше давало вечный 409 при каждой публикации без диагностики,
  // а прыжок generation отравлял rollback-guard. Теперь — понятный
  // отказ до скачивания заметок и до записи watermark.
  if (headerVaultId && manifest.vaultId !== headerVaultId) {
    throw new Error(
      "Манифест на сервере принадлежит другому хранилищу: vaultId " +
      "манифеста не совпадает с vaultId заголовка. Похоже на " +
      "частичное восстановление из разных копий. Открытие " +
      "остановлено, чтобы не смешать данные; восстановите " +
      "заголовок и манифест из одной копии.")
  }
  if (Number.isSafeInteger(head.generation) &&
      manifest.generation !== head.generation) {
    throw new Error(
      "Поколение манифеста (" + manifest.generation + ") не " +
      "совпадает с поколением головы сервера (" + head.generation +
      "). Похоже на частичное восстановление или рассинхронизацию " +
      "копии: публикация поверх давала бы вечный конфликт 409. " +
      "Открытие остановлено; восстановите голову и манифест из " +
      "одной копии.")
  }
  await hydrateRollbackWatermark(manifest.vaultId)
  // Только проверка: watermark пишется в конце, после успешной
  // загрузки, вместе с manifestId.
  checkNoRollback(manifest.vaultId, manifest.generation)

  const damaged: NonNullable<V2State["damaged"]> = []
  let known = decrypted.get(key)
  if (!known) decrypted.set(key, known = new Map())
  let parsed = parsedNotes.get(key)
  if (!parsed) parsedNotes.set(key, parsed = new Map())
  // Тёплый кэш читается одной транзакцией, а не по одной на заметку.
  const local = await getCachedObjects(manifest.notes
    .map(n => n.objectId)
    .filter(id => !parsed.has(id) && !known.has(id)))
  const loaded = await Promise.all(
    manifest.notes.map(async entry => {
      try {
      // ID выводится из содержимого: тот же ID — та же заметка,
      // переиспользуем объект без расшифровки и parse.
      const cached = parsed.get(entry.objectId)
      if (cached && cached.id === entry.id &&
          parsedNoteReusable(cached, manifest))
        return cached
      let text = known.get(entry.objectId)
      if (text === undefined) {
        text = dec.decode(await decryptObject(
          key, entry.objectId, "note",
          local.get(entry.objectId) ?? await getObject(entry.objectId)))
        known.set(entry.objectId, text)
      }
      const payload = JSON.parse(text)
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

      }))

      for (const file of note.files ?? []) {
        const attachmentRef = manifest.attachments[file.id]
        file.objectId ??= attachmentRef?.split(":")[0]
        if (!file.hash && attachmentRef) {
          const hash = attachmentRef.split(":").slice(1).join(":")
          if (hash && hash !== "unknown") file.hash = hash
        }
        file.data = undefined
      }

      parsed.set(entry.objectId, note)
      return note
      } catch (error) {
        // Сбой сети или сервера — не повреждение: прерываем открытие.
        if (error instanceof CloudError && error.status !== 404 &&
            error.code !== "OBJECT_MISSING" && error.code !== "INTEGRITY_ERROR") {
          throw error
        }
        void deleteCachedObject(entry.objectId)
        const own = (map: Record<string, string>) => Object.fromEntries(
          Object.entries(map).filter(([, ref]) =>
            entry.refs?.includes(ref.split(":")[0])))
        damaged.push({
          entry,
          attachments: own(manifest.attachments),
          thumbs: own(manifest.thumbs ?? {})
        })
        return null
      }
    })
  )
  const notes = loaded.filter((n): n is Note => n !== null)
  // Корзины перемешивают порядок: восстанавливаем «новые сверху».
  if (chunks) notes.sort((a, b) => b.created - a.created)

  // Кэши обрезаем до текущего манифеста: версии, которых в нём
  // уже нет, не должны вечно держать текст и объекты в памяти.
  const liveObjectIds = new Set(manifest.notes.map(n => n.objectId))
  for (const cache of [known, parsed] as Map<string, unknown>[]) {
    for (const objectId of cache.keys()) {
      if (!liveObjectIds.has(objectId)) cache.delete(objectId)
    }
  }

  // Повреждённые версии истории не теряются молча. Один раз на
  // манифест: pull каждые 30 с не должен забивать журнал.
  const badVersions = countDamagedVersions(
    manifest.history, new Set(manifest.notes.map(n => n.id)))
  if (badVersions && reportedManifest.get(key) !== head.manifestId) {
    reportedManifest.set(key, head.manifestId)
    logDiag("error",
      "Пропущено повреждённых версий истории: " + badVersions)
  }

  // Метаданные валидируются схемой, заметки подставляются объектами
  // как есть: vaultSchema.parse по всему хранилищу клонировал бы
  // каждую и сносил переиспользование из parsedNotes.
  //
  // 1.0.15: битое мета-поле (folders/inboxKey/searches и соседние)
  // деградирует по полю в пустое/дефолт с записью в журнал, а не
  // роняет открытие всего хранилища: заметки важнее реестра папок.
  // Деградация видна в журнале; следующее сохранение запишет
  // манифест уже без битого поля.
  const degraded: string[] = []
  const metaField = <T>(
    field: string,
    schema: {
      safeParse(value: unknown):
        { success: true; data: T } | { success: false }
    },
    value: unknown,
    fallback: T
  ): T => {
    if (value === undefined) return fallback
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data
    degraded.push(field)
    return fallback
  }
  const shape = vaultSchema.shape
  const folders = metaField(
    "folders", shape.folders, manifest.folders ?? [], [])
  const inboxKey = metaField(
    "inboxKey", shape.inboxKey, manifest.inboxKey, undefined)
  const widgetKey = metaField(
    "widgetKey", shape.widgetKey, manifest.widgetKey, undefined)
  const widgetCommands = metaField(
    "widgetCommands", shape.widgetCommands,
    Array.isArray(manifest.widgetCommands)
      ? manifest.widgetCommands.slice(-200)
      : manifest.widgetCommands,
    undefined)
  const searches = metaField(
    "searches", shape.searches, manifest.searches, undefined)
  const sectionPrefs = metaField(
    "sectionPrefs", shape.sectionPrefs, manifest.sectionPrefs, undefined)
  if (degraded.length &&
      reportedDegraded.get(key) !== head.manifestId) {
    reportedDegraded.set(key, head.manifestId)
    logDiag("error",
      "Повреждённые поля манифеста пропущены при открытии: " +
      degraded.join(", ") +
      ". Заметки открыты; поле восстановится при следующем " +
      "сохранении в пустом/дефолтном виде.")
  }
  const meta = vaultSchema.parse({
    schemaVersion: 1, id: manifest.vaultId, notes: [],
    folders,
    ...(inboxKey ? { inboxKey } : {}),
    ...(widgetKey ? { widgetKey } : {}),
    ...(widgetCommands?.length ? { widgetCommands } : {}),
    ...(searches ? { searches } : {}),
    ...(sectionPrefs ? { sectionPrefs } : {})
  })

  // 1.0.15: watermark отката — только теперь, после успешной
  // загрузки состояния, и вместе с manifestId. Битый/чужой манифест
  // с прыгнувшим generation guard больше не отравляет.
  recordWatermark(manifest.vaultId, manifest.generation, head.manifestId)

  return {
    manifestId: head.manifestId,
    generation: manifest.generation,
    deviceId: manifest.deviceId,
    vault: { ...meta, notes },
    state: {
      manifestId: head.manifestId,
      generation: manifest.generation,
      noteObjects: Object.fromEntries(manifest.notes
        .filter(n => !damaged.some(d => d.entry.id === n.id)).map(n =>
        [n.id, {
          objectId: n.objectId, hash: n.hash, at: n.at,
          persistedAt: n.persistedAt, refs: n.refs
        }])),
      attachments: manifest.attachments,
      damaged,
      chunks,
      history: sanitizeHistory(
        manifest.history, new Set(manifest.notes.map(n => n.id))),
      meta: metaOf(meta)
    },
    remoteHashes: Object.fromEntries(
      manifest.notes.filter(n => !damaged.some(d => d.entry.id === n.id)).map(n => [n.id, n.hash])
    )
  }
}

export async function openV2(
  header: Envelope, secret: string,
  recoveryMode = false, newPassword?: string,
  onStage?: (stage: string) => void,
  // 1.0.7: хэш байтов заголовка при загрузке (loadHeaderWithDigest).
  headerDigest?: string
): Promise<Session> {
  if (recoveryMode && !newPassword) throw new Error("Задайте новый пароль.")
  onStage?.("Проверяем пароль…")
  const unlocked = await unwrapVaultKey(header, secret, recoveryMode, newPassword)
  onStage?.("Загружаем и расшифровываем заметки…")
  const remote = await loadRemoteState(unlocked.key, header.vaultId)

  const session: Session = {
    key: unlocked.key, vault: remote.vault,
    envelope: { ...unlocked.envelope, revision: remote.generation },
    v2: remote.state,
    headerDigest
  }
  if (recoveryMode) {
    // Новый пароль: обновляем заголовок с новыми обёртками ключа.
    // CAS по хэшу загрузки: если заголовок успели сменить после
    // загрузки, сервер отклонит перезапись вместо тихой порчи.
    // Без хэша загрузки серверный заголовок сверяется с тем, что
    // открывали, по полям обёрток.
    const expected = headerDigest ??
      await verifiedHeaderDigest(header)
    const bytes = enc.encode(JSON.stringify(unlocked.envelope))
    await putHeaderCas(bytes, expected)
    session.headerDigest = await headerDigestOf(bytes)
  }
  return session
}

// Открытие хранилища ключом доверенного устройства: без пароля.
// Расшифровка манифеста тем же ключом и есть проверка, что ключ
// от этого хранилища.
export async function openV2WithKey(
  header: Envelope, key: CryptoKey, headerDigest?: string
): Promise<Session> {
  const remote = await loadRemoteState(key, header.vaultId)
  return {
    key,
    vault: remote.vault,
    envelope: { ...header, revision: remote.generation },
    v2: remote.state,
    headerDigest
  }
}

// Объект истории из копии: уже зашифрован тем же ключом.
export interface RestoredObject {
  id: string
  kind: "note" | "attachment"
  bytes: Uint8Array
}

export type RestoredSession = Session & { historyObjects?: RestoredObject[] }

// Вложения, чьи байты есть в копии, загружаются заново: старые ссылки
// в пустом хранилище ведут в никуда, а uploadAttachment по совпавшему
// хэшу пропустил бы загрузку.
function detachStored(vault: Vault): Vault {
  return {
    ...vault,
    notes: vault.notes.map(note => ({
      ...note,
      images: note.images.map(image => ({
        ...image,
        ...(image.data ? { objectId: undefined, hash: undefined } : {}),
        ...(image.data || image.thumb
          ? { thumbObjectId: undefined, thumbHash: undefined } : {})
      })),
      ...(note.files ? {
        files: note.files.map(file => file.data
          ? { ...file, objectId: undefined, hash: undefined } : file)
      } : {})
    }))
  }
}

// Замена существующего хранилища копией: пока манифест не загружен,
// старые заголовок и данные остаются нетронутыми.
export async function replaceVault(
  source: RestoredSession,
  onProgress?: (done: number, total: number) => void
): Promise<Session> {
  const head = await getHead2()
  const objects = source.historyObjects ?? []
  let done = 0
  for (const object of objects) {
    await putObject(object.id, object.kind, object.bytes, true)
    onProgress?.(++done, objects.length)
  }
  const exists = head.exists && head.manifestId
  const session: Session = {
    key: source.key,
    envelope: await sealHeader(source.key, source.envelope),
    vault: detachStored(source.vault),
    v2: {
      manifestId: exists ? head.manifestId : null,
      generation: exists ? head.generation ?? 0 : 0,
      noteObjects: {}, attachments: {},
      history: source.v2?.history
    }
  }
  const result = exists
    ? await persistV2(
      session, session.vault, undefined,
      (expected, id, generation) =>
        publishRekey(expected, id, generation, session.envelope, false,
          head.headerSha256 ?? undefined),
      onProgress)
    : await publishNew(session, onProgress)
  // Владелец сам заменяет хранилище копией: прежняя отметка поколения
  // иначе приняла бы восстановленное за атаку отката. Сбрасываем только
  // после успешной публикации: упавшая замена guard не трогает.
  result.headerDigest =
    await headerDigestOfEnvelope(session.envelope)
  clearRollbackWatermark(source.vault.id)
  if (result.v2?.generation) {
    recordWatermark(
      source.vault.id, result.v2.generation, result.v2.manifestId)
  }
  return result
}

export async function importV1ToV2(
  imported: Envelope, secret: string
): Promise<Session> {
  return replaceVault(await unlockVault(imported, secret))
}

export async function publishNew(
  session: Session,
  onProgress?: (done: number, total: number) => void
): Promise<Session> {
  const headerBytes = enc.encode(JSON.stringify(session.envelope))
  // 1.0.28 (К2): CAS заголовка обязателен при существующем header.
  const current = await getObject(HEADER_ID).catch(() => null)
  await putObject(HEADER_ID, "header", headerBytes, false,
    current ? await headerDigestOf(current) : "none")
  return persistV2(
    { ...session, headerDigest: await headerDigestOf(headerBytes) },
    session.vault, undefined, publishHead, onProgress)
}
