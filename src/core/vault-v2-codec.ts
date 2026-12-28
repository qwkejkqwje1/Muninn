// Кодек манифеста и крипта объектов v2: gzip+MGZ1, паддинг заметок,
// AES-GCM объектов, детерминированные objectId (keyed-CAS). Выделено
// из vault-v2.ts в 1.0.3 механически; vault-v2 реэкспортирует
// публичные имена, формат хранилища не менялся.
import { base64 } from "./crypto"
import type { Vault } from "./models"
import type { FolderMeta } from "./organization/folder-ops"
import type { VersionEntry } from "./history"

export const enc = new TextEncoder()
export const dec = new TextDecoder()
export const HEADER_ID = "header"
const MGZ_MAGIC = new Uint8Array([0x4d, 0x47, 0x5a, 0x31]) // "MGZ1"
const NOTE_PAD_BLOCK = 256

/**
 * Сжимает JSON манифеста через gzip с префиксом "MGZ1" перед шифрованием.
 * На больших базах уменьшает размер манифеста в 5–8 раз.
 */
export async function encodeManifestBytes(
  manifest: unknown
): Promise<Uint8Array> {
  const raw = enc.encode(JSON.stringify(manifest))
  // 0.7: fflate отдельным чанком, не в стартовом бандле.
  const { gzipSync } = await import("fflate")
  const gz = gzipSync(raw, { level: 6 })
  const out = new Uint8Array(MGZ_MAGIC.length + gz.byteLength)
  out.set(MGZ_MAGIC, 0)
  out.set(gz, MGZ_MAGIC.length)
  return out
}

/**
 * Декодирует манифест: поддерживает как сжатый "MGZ1", так и
 * старый несжатый JSON (100% обратная совместимость).
 */
export async function decodeManifestBytes(
  bytes: Uint8Array
): Promise<unknown> {
  const isGzip =
    bytes.byteLength > 4 &&
    bytes[0] === MGZ_MAGIC[0] &&
    bytes[1] === MGZ_MAGIC[1] &&
    bytes[2] === MGZ_MAGIC[2] &&
    bytes[3] === MGZ_MAGIC[3]
  const plain = isGzip
    ? (await import("fflate")).gunzipSync(bytes.subarray(4))
    : bytes
  return JSON.parse(dec.decode(plain))
}

/**
 * Выравнивает JSON заметки пробелами до кратности 256 байт перед
 * шифрованием AES-GCM, чтобы скрыть точную длину коротких заметок.
 * JSON.parse игнорирует хвостовые пробелы, поэтому старые клиенты
 * читают такие заметки без каких-либо изменений.
 */
export function padNoteJsonBytes(raw: Uint8Array): Uint8Array {
  const rem = raw.byteLength % NOTE_PAD_BLOCK
  if (rem === 0) return raw
  const padded = new Uint8Array(raw.byteLength + (NOTE_PAD_BLOCK - rem))
  padded.set(raw, 0)
  padded.fill(0x20, raw.byteLength)
  return padded
}

export interface Manifest {
  schemaVersion: 2
  vaultId: string
  generation: number
  inboxKey?: Vault["inboxKey"]
  // 0.6.43: ключ виджета Pogodel и дедуп его команд, опционально.
  // Старый клиент поля при сохранении потеряет — виджет просто
  // переподключается из настроек нового клиента.
  widgetKey?: Vault["widgetKey"]
  widgetCommands?: string[]
  searches?: string[]
  sectionPrefs?: Vault["sectionPrefs"]
  notes: {
    id: string
    objectId: string
    hash: string
    at?: number
    persistedAt?: number
    refs?: string[]
  }[]
  attachments: Record<string, string>
  // 0.1.6: опционально, манифесты 0.1.5 без thumbs открываются как есть.
  thumbs?: Record<string, string>
  // 0.3.0: устройство последнего писателя, опционально; экран
  // конфликтов показывает его имя, если устройство известно.
  deviceId?: string
  // 0.5.0: история версий заметок, опционально. Старые клиенты
  // поле игнорируют, но и не сохраняют: версии не теряются, пока
  // вторым устройством не пишет клиент без истории.
  history?: Record<string, VersionEntry[]>
  // 0.6.0: реестр папок (пустые папки, цвет, порядок), опционально.
  folders?: FolderMeta[]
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

// Keyed-CAS: детерминированный UUIDv4-совместимый objectId из
// HMAC-SHA256(dedupKey, kind + ":" + plaintext). Подключ dedupKey
// выводится через доменно-разделённый AES-GCM PRF, поэтому работает
// даже с неизвлекаемым CryptoKey доверенного устройства (extractable=false).
const dedupKeyCache = new WeakMap<CryptoKey, Promise<CryptoKey>>()
const DEDUP_IV = new Uint8Array(12)
const DEDUP_AAD = enc.encode("muninn-v2-dedup-key-v1")
const DEDUP_SEED = enc.encode("muninn-v2-dedup-seed-v1")

function getDedupKey(vaultKey: CryptoKey): Promise<CryptoKey> {
  let cached = dedupKeyCache.get(vaultKey)
  if (!cached) {
    cached = (async () => {
      const prf = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: DEDUP_IV, additionalData: DEDUP_AAD },
        vaultKey,
        DEDUP_SEED
      )
      const raw = await crypto.subtle.digest("SHA-256", prf)
      return crypto.subtle.importKey(
        "raw",
        raw,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      )
    })()
    dedupKeyCache.set(vaultKey, cached)
  }
  return cached
}

function bytesToUuidV4(bytes: Uint8Array): string {
  const b = bytes.slice(0, 16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, x => x.toString(16).padStart(2, "0")).join("")
  return (
    hex.slice(0, 8) + "-" +
    hex.slice(8, 12) + "-" +
    hex.slice(12, 16) + "-" +
    hex.slice(16, 20) + "-" +
    hex.slice(20, 32)
  )
}

export async function deriveObjectId(
  vaultKey: CryptoKey,
  kind: "note" | "attachment" | "thumb",
  plaintext: Uint8Array
): Promise<string> {
  const hmacKey = await getDedupKey(vaultKey)
  const prefix = enc.encode(kind + ":")
  const input = new Uint8Array(prefix.byteLength + plaintext.byteLength)
  input.set(prefix, 0)
  input.set(plaintext, prefix.byteLength)
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", hmacKey, input))
  return bytesToUuidV4(sig)
}

export async function hashText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text))
  return base64(new Uint8Array(digest))
}

export function refOf(
  objectId: string | undefined,
  hash: string | undefined
): string | undefined {
  return objectId && hash ? objectId + ":" + hash : undefined
}

// Загрузка одного зашифрованного объекта вложения/миниатюры.
