import { base64, bytes64 } from "./crypto"

// Zero-Knowledge Sealed Box для внешнего Inbox API:
// гибридное шифрование RSA-OAEP (SHA-256, 2048 бит) + эфемерный AES-256-GCM.
// Внешний скрипт/расширение шифрует заметку публичным ключом (SPKI PEM)
// ДО отправки на /api/v1/inbox; сервер хранит только шифротекст, а
// расшифровать может только клиент своим приватным ключом, завёрнутым в vaultKey.

export const SEALED_PREFIX = "MUNINN-SEALED-V1:"
const PRIV_AAD = new TextEncoder().encode("muninn-inbox-privkey-v1")
const PAYLOAD_AAD = new TextEncoder().encode("muninn-inbox-sealed-v1")
const enc = new TextEncoder()
const dec = new TextDecoder("utf-8", { fatal: true })

export interface InboxKeyPair {
  publicPem: string
  wrappedPrivate: {
    iv: string
    cipher: string
  }
}

export interface SealedInboxData {
  title?: string
  body: string
  folder?: string
  tags?: string[]
  kind?: "note" | "task"
  clip?: boolean
  image?: string
}

function spkiToPem(spki: ArrayBuffer): string {
  const b64 = base64(new Uint8Array(spki))
  const lines = b64.match(/.{1,64}/g) ?? [b64]
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`
}

function pemToSpki(pem: string): Uint8Array {
  const clean = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "")
  return bytes64(clean)
}

export async function generateInboxKeyPair(
  vaultKey: CryptoKey
): Promise<InboxKeyPair> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["encrypt", "decrypt"]
  )

  const spki = await crypto.subtle.exportKey("spki", pair.publicKey)
  const pkcs8 = new Uint8Array(
    await crypto.subtle.exportKey("pkcs8", pair.privateKey)
  )

  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: PRIV_AAD, tagLength: 128 },
      vaultKey,
      pkcs8
    )
  )
  pkcs8.fill(0)

  return {
    publicPem: spkiToPem(spki),
    wrappedPrivate: {
      iv: base64(iv),
      cipher: base64(cipher)
    }
  }
}

// Переобёртка приватного ключа Inbox при полной ротации vaultKey
// (0.6.40): раньше wrappedPrivate оставался зашифрован старым
// ключом и после ротации sealed-записи переставали открываться.
export async function rewrapInboxKeyPair(
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
  pair: InboxKeyPair
): Promise<InboxKeyPair> {
  const pkcs8 = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes64(pair.wrappedPrivate.iv),
        additionalData: PRIV_AAD,
        tagLength: 128
      },
      oldVaultKey,
      bytes64(pair.wrappedPrivate.cipher)
    )
  )
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const cipher = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: PRIV_AAD, tagLength: 128 },
        newVaultKey,
        pkcs8
      )
    )
    return {
      publicPem: pair.publicPem,
      wrappedPrivate: { iv: base64(iv), cipher: base64(cipher) }
    }
  } finally {
    pkcs8.fill(0)
  }
}

export async function sealInboxPayload(
  publicPem: string,
  payload: SealedInboxData
): Promise<string> {
  const pubBytes = pemToSpki(publicPem)
  const pubKey = await crypto.subtle.importKey(
    "spki",
    pubBytes.slice().buffer,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["encrypt"]
  )

  const rawAes = crypto.getRandomValues(new Uint8Array(32))
  const aesKey = await crypto.subtle.importKey(
    "raw",
    rawAes,
    "AES-GCM",
    false,
    ["encrypt"]
  )

  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: PAYLOAD_AAD, tagLength: 128 },
      aesKey,
      enc.encode(JSON.stringify(payload))
    )
  )

  const wrappedAes = new Uint8Array(
    await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pubKey, rawAes)
  )
  rawAes.fill(0)

  return `${SEALED_PREFIX}${base64(wrappedAes)}:${base64(iv)}:${base64(cipher)}`
}

export async function unsealInboxPayload(
  vaultKey: CryptoKey,
  keyPair: InboxKeyPair,
  sealedText: string
): Promise<SealedInboxData> {
  if (!sealedText.startsWith(SEALED_PREFIX)) {
    throw new Error("Некорректный формат зашифрованного Inbox-сообщения.")
  }
  const parts = sealedText.slice(SEALED_PREFIX.length).split(":")
  if (parts.length !== 3) {
    throw new Error("Повреждённый конверт MUNINN-SEALED-V1.")
  }

  const pkcs8 = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes64(keyPair.wrappedPrivate.iv),
        additionalData: PRIV_AAD,
        tagLength: 128
      },
      vaultKey,
      bytes64(keyPair.wrappedPrivate.cipher)
    )
  )

  const privKey = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8.slice().buffer,
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["decrypt"]
  )
  pkcs8.fill(0)

  const rawAes = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "RSA-OAEP" },
      privKey,
      bytes64(parts[0])
    )
  )
  const aesKey = await crypto.subtle.importKey(
    "raw",
    rawAes,
    "AES-GCM",
    false,
    ["decrypt"]
  )
  rawAes.fill(0)

  const plain = new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes64(parts[1]),
        additionalData: PAYLOAD_AAD,
        tagLength: 128
      },
      aesKey,
      bytes64(parts[2])
    )
  )

  return sanitizeInboxData(JSON.parse(dec.decode(plain)))
}

// 1.0.18 (D): конверт приходит извне, полям доверять нельзя.
// Длинный заголовок ломал noteSchema и останавливал публикацию
// всего хранилища; tags строкой ломал разбор. Обрезаем по лимитам
// схемы заметки, типы приводим, мусор отбрасываем.
export function sanitizeInboxData(raw: unknown): SealedInboxData {
  const obj = (raw && typeof raw === "object" ? raw : {}) as
    Record<string, unknown>
  const str = (v: unknown, max: number) =>
    typeof v === "string" ? v.slice(0, max) : undefined
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t): t is string => typeof t === "string")
        .map(t => t.slice(0, 100)).slice(0, 100)
    : undefined
  return {
    title: str(obj.title, 300),
    body: str(obj.body, 1000000) ?? "",
    folder: str(obj.folder, 100),
    tags,
    kind: obj.kind === "task" ? "task" : obj.kind === "note" ? "note" : undefined
  }
}
