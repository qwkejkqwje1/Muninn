// 1.0.29: крипта QR-сопряжения нового устройства.
//
// Новое устройство генерирует эфемерную пару ECDH P-256 и секрет
// получения пакета. Старое устройство после подтверждения шифрует
// пакет {ключ хранилища, токен нового устройства} на эфемерный
// публичный ключ: ECDH → HKDF-SHA256 → AES-256-GCM, AAD привязывает
// пакет к сопряжению, хранилищу и устройству. Сервер видит только
// публичный ключ и шифротекст; токен генерируется на старом устройстве,
// серверу уходит лишь его SHA-256.

import { importVaultKey } from "./crypto"

const enc = new TextEncoder()
const dec = new TextDecoder("utf-8", { fatal: true })
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const B64URL = /^[A-Za-z0-9_-]+$/

export function b64url(bytes: Uint8Array): string {
  let text = ""
  for (let i = 0; i < bytes.length; i += 16384) {
    text += String.fromCharCode(...bytes.subarray(i, i + 16384))
  }
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "")
}

export function bytesB64url(text: string): Uint8Array {
  if (!B64URL.test(text)) throw new Error("Некорректные данные сопряжения.")
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - text.length % 4) % 4)
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0))
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", enc.encode(text)))
  return Array.from(hash).map(b => b.toString(16).padStart(2, "0")).join("")
}

export interface PairingCode {
  id: string
  code: string
}

// QR несёт ссылку вида https://…/#pair=<id>.<код>: фрагмент на сервер
// не уходит. Вручную можно вставить ссылку целиком или только id.// код.
export function pairingQrText(
  origin: string, id: string, code: string
): string {
  return origin.replace(/\/$/, "") + "/#pair=" + id + "." + code
}

export function parsePairingCode(text: string): PairingCode | null {
  const trimmed = text.trim()
  const fragment = trimmed.match(/#pair=([^\s&]+)/)?.[1] ??
    trimmed.match(/[?&]pair=([^\s&]+)/)?.[1] ??
    trimmed
  let decoded: string
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    return null
  }
  const match = decoded.match(
    /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{32,64})$/i)
  if (!match || !UUID.test(match[1])) return null
  return { id: match[1].toLowerCase(), code: match[2] }
}

export interface PairingClaimKeys {
  privateKey: CryptoKey
  publicKey: string
  claimSecret: string
  claimSecretHash: string
}

export async function createPairingClaimKeys(): Promise<PairingClaimKeys> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
  const spki = new Uint8Array(
    await crypto.subtle.exportKey("spki", pair.publicKey))
  const claimSecret = b64url(crypto.getRandomValues(new Uint8Array(32)))
  return {
    privateKey: pair.privateKey,
    publicKey: b64url(spki),
    claimSecret,
    claimSecretHash: await sha256Hex(claimSecret)
  }
}

// Короткий отпечаток эфемерного ключа: старое устройство показывает
// его рядом с именем, новое — у себя; совпадение глазами подтверждает,
// что заявку подал именно тот экран.
export async function pairingFingerprint(
  publicKey: string
): Promise<string> {
  const hash = await sha256Hex(publicKey)
  return hash.slice(0, 16).toUpperCase().match(/.{4}/g)!.join("-")
}

function pairingContext(
  pairingId: string, vaultId: string, deviceId: string
): Uint8Array {
  return enc.encode(
    "muninn-pairing-v1:" + pairingId + ":" + vaultId + ":" + deviceId)
}

async function derivePairingKey(
  privateKey: CryptoKey,
  publicKey: CryptoKey,
  pairingId: string,
  vaultId: string,
  deviceId: string
): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: publicKey }, privateKey, 256)
  try {
    const hkdf = await crypto.subtle.importKey(
      "raw", shared, "HKDF", false, ["deriveKey"])
    return await crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: enc.encode(pairingId),
        info: pairingContext(pairingId, vaultId, deviceId)
      },
      hkdf,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    )
  } finally {
    new Uint8Array(shared).fill(0)
  }
}

async function importClaimPublicKey(publicKey: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki", bytesB64url(publicKey) as BufferSource,
    { name: "ECDH", namedCurve: "P-256" }, false, [])
}

export interface SealedPairing {
  payload: string
  tokenHash: string
}

// Старое устройство: пакет новому. rawVaultKey вызывающий зануляет сам.
export async function sealPairingPayload(input: {
  pairingId: string
  vaultId: string
  deviceId: string
  claimPublicKey: string
  rawVaultKey: Uint8Array
}): Promise<SealedPairing> {
  if (input.rawVaultKey.length !== 32) {
    throw new Error("Некорректный ключ хранилища.")
  }
  const token = "mdt_" + b64url(crypto.getRandomValues(new Uint8Array(32)))
  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])
  const key = await derivePairingKey(
    ephemeral.privateKey,
    await importClaimPublicKey(input.claimPublicKey),
    input.pairingId, input.vaultId, input.deviceId)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plain = enc.encode(JSON.stringify({
    v: 1,
    vaultId: input.vaultId,
    deviceId: input.deviceId,
    token,
    vaultKey: b64url(input.rawVaultKey)
  }))
  try {
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: iv as BufferSource,
        additionalData: pairingContext(
          input.pairingId, input.vaultId, input.deviceId) as BufferSource
      },
      key, plain as BufferSource))
    const epk = new Uint8Array(
      await crypto.subtle.exportKey("spki", ephemeral.publicKey))
    return {
      payload: JSON.stringify({
        v: 1, epk: b64url(epk), iv: b64url(iv), cipher: b64url(cipher)
      }),
      tokenHash: await sha256Hex(token)
    }
  } finally {
    plain.fill(0)
  }
}

export interface OpenedPairing {
  vaultId: string
  deviceId: string
  token: string
  key: CryptoKey
}

// Новое устройство: открыть пакет своим эфемерным приватным ключом.
export async function openPairingPayload(input: {
  pairingId: string
  vaultId: string
  deviceId: string
  privateKey: CryptoKey
  payload: string
}): Promise<OpenedPairing> {
  const parsed = JSON.parse(input.payload) as Record<string, unknown>
  if (parsed.v !== 1 ||
      typeof parsed.epk !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.cipher !== "string") {
    throw new Error("Некорректный пакет сопряжения.")
  }
  const key = await derivePairingKey(
    input.privateKey,
    await importClaimPublicKey(parsed.epk),
    input.pairingId, input.vaultId, input.deviceId)
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytesB64url(parsed.iv) as BufferSource,
      additionalData: pairingContext(
        input.pairingId, input.vaultId, input.deviceId) as BufferSource
    },
    key, bytesB64url(parsed.cipher) as BufferSource))
  let raw: Uint8Array | null = null
  try {
    const data = JSON.parse(dec.decode(plain)) as Record<string, unknown>
    if (data.v !== 1 || data.vaultId !== input.vaultId ||
        data.deviceId !== input.deviceId ||
        typeof data.token !== "string" ||
        !/^mdt_[A-Za-z0-9_-]{43}$/.test(data.token) ||
        typeof data.vaultKey !== "string") {
      throw new Error("Пакет сопряжения не для этого устройства.")
    }
    raw = bytesB64url(data.vaultKey)
    return {
      vaultId: input.vaultId,
      deviceId: input.deviceId,
      token: data.token,
      key: await importVaultKey(raw)
    }
  } finally {
    plain.fill(0)
    raw?.fill(0)
  }
}
