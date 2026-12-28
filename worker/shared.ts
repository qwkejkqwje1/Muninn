// Общие помощники воркера: HTTP-ответы, авторизация главным ключом,
// валидация конвертов и доступ к хранилищу шифротекста. Выделено из
// index.ts в 1.0.3 механически, поведение не менялось.
import { createBlobStore } from "./blobstore.js"
import type { BlobStoreSet } from "./blobstore.js"
import type { Access, Bytes, Env } from "./env.js"

export const MAX_BYTES = 24 * 1024 * 1024

export const ROOT_SNAPSHOT = "ROOT"

export const encoder = new TextEncoder()

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const BASE64_PATTERN =
  /^[A-Za-z0-9+/]+={0,2}$/

export function json(
  data: unknown, status: number = 200,
  additional: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,

    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...additional
    }
  })
}

export function failure(status: number, code: string, message: string): Response {
  return json({
    ok: false,
    code,
    message
  }, status)
}

// 1.0.15 (H3): админ-операции — только главный ключ. Full-токен
// доверенного устройства получает понятный отказ, а не тихий 403:
// клиент показывает message пользователю как есть.
export function adminOnly(access: Access): Response | null {
  return access.admin ? null : failure(
    403, "ADMIN_ONLY",
    "Действие доступно только с главным ключом доступа. " +
    "Войдите главным ключом и повторите.")
}

export async function digest(bytes: BufferSource): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes)
  )
}

export async function sha256(bytes: Bytes): Promise<string> {
  bytes = bytes as Uint8Array
  const hash = await digest(bytes)

  return Array.from(hash)
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("")
}

export async function authorized(request: Request, env: Env): Promise<boolean> {
  const header = request.headers.get("Authorization")

  if (!header?.startsWith("Bearer ")) {
    return false
  }

  if (
    !env.MUNINN_ACCESS_TOKEN ||
    env.MUNINN_ACCESS_TOKEN.length < 40
  ) {
    return false
  }

  const provided = header.slice(7)

  if (provided.length > 256) {
    return false
  }

  const actual = await digest(
    encoder.encode(provided)
  )

  const expected = await digest(
    encoder.encode(env.MUNINN_ACCESS_TOKEN)
  )

  return crypto.subtle.timingSafeEqual(
    actual,
    expected
  )
}

export function hasExactKeys(value: unknown, allowed: string[]): value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    return false
  }

  const keys = Object.keys(value)

  return (
    keys.length === allowed.length &&
    keys.every(key => allowed.includes(key))
  )
}

export function validBase64(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.length % 4 === 0 &&
    BASE64_PATTERN.test(value)
  )
}

export interface CryptoBox {
  iv: string
  cipher: string
}

export function validBox(box: unknown, wrappedKey: boolean = false): box is CryptoBox {
  if (!hasExactKeys(box, ["iv", "cipher"])) {
    return false
  }

  if (
    !validBase64(box.iv, 16) ||
    box.iv.length !== 16
  ) {
    return false
  }

  try {
    if (atob(box.iv).length !== 12) {
      return false
    }
  } catch {
    return false
  }

  if (!validBase64(box.cipher, MAX_BYTES)) {
    return false
  }

  if (wrappedKey) {
    try {
      return atob(box.cipher).length === 48
    } catch {
      return false
    }
  }

  return box.cipher.length >= 24
}

export interface Envelope {
  format: string
  vaultId: string
  revision: number
  kdf: string
  iterations: number
  salt: string
  passwordBox: CryptoBox
  recoveryBox: CryptoBox
  dataBox: CryptoBox
}

export function validEnvelope(value: unknown): value is Envelope {
  if (
    !hasExactKeys(value, [
      "format",
      "vaultId",
      "revision",
      "kdf",
      "iterations",
      "salt",
      "passwordBox",
      "recoveryBox",
      "dataBox"
    ])
  ) {
    return false
  }

  if (value.format !== "muninn-v1") {
    return false
  }

  if (
    typeof value.vaultId !== "string" ||
    !UUID_PATTERN.test(value.vaultId)
  ) {
    return false
  }

  if (
    !Number.isSafeInteger(value.revision as number) ||
    (value.revision as number) < 1 ||
    (value.revision as number) > 1000000000
  ) {
    return false
  }

  if (
    value.kdf !== "PBKDF2-SHA256" ||
    value.iterations !== 600000
  ) {
    return false
  }

  if (!validBase64(value.salt, 24)) {
    return false
  }

  try {
    if (atob(value.salt).length !== 16) {
      return false
    }
  } catch {
    return false
  }

  return (
    validBox(value.passwordBox, true) &&
    validBox(value.recoveryBox, true) &&
    validBox(value.dataBox)
  )
}


export const OBJECT_ID = /^[A-Za-z0-9-]{1,80}$/

// Хранилище шифротекста: primary (биндинг VAULT — Workers KV или R2)
// плюс необязательные bulk и mirror на S3/WebDAV (см. blobstore.js).
// Формат объектов и клиента от выбора не зависят.
export function store(env: Env): BlobStoreSet {
  return createBlobStore(env)
}
