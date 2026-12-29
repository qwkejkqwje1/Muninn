import * as z from "zod/mini"
import {
  vaultSchema,
  emptyVault,
  type Vault
} from "./models"

const enc = new TextEncoder()
const dec = new TextDecoder("utf-8", { fatal: true })

const ITERATIONS = 600000
export const ARGON2_DEFAULT = { m: 32768, t: 3, p: 1 } as const
export type KdfKind = "PBKDF2-SHA256" | "Argon2id"

export const MAX_DATA_BYTES = 16 * 1024 * 1024

export function base64(bytes: Uint8Array): string {
  let result = ""

  for (let i = 0; i < bytes.length; i += 16384) {
    result += String.fromCharCode(
      ...bytes.subarray(i, i + 16384)
    )
  }

  return btoa(result)
}

export function bytes64(s: string): Uint8Array {
  return Uint8Array.from(
    atob(s),
    c => c.charCodeAt(0)
  )
}

function random(n: number) {
  return crypto.getRandomValues(new Uint8Array(n))
}

const b64 = z.string()
  .check(z.regex(/^[A-Za-z0-9+/]+={0,2}$/))

const boxSchema = z.object({
  iv: b64.check(z.length(16)),
  cipher: b64.check(z.maxLength(24000000))
})

// Границы KDF проверяются до запуска: подменённый заголовок не
// должен ни ослабить защиту, ни заставить клиент выделить сотни
// мегабайт. Приложение всегда писало ARGON2_DEFAULT; нижняя граница —
// минимум OWASP, верхняя — 128 МиБ.
export const ARGON2_LIMITS = {
  m: [19456, 131072], t: [2, 8], p: [1, 4]
} as const
const kdfInt = ([min, max]: readonly [number, number]) => {
  const message = "Недопустимые параметры защиты пароля в заголовке хранилища."
  return z.int().check(z.minimum(min, message), z.maximum(max, message))
}

export const argon2ParamsSchema = z.object({
  m: kdfInt(ARGON2_LIMITS.m),
  t: kdfInt(ARGON2_LIMITS.t),
  p: kdfInt(ARGON2_LIMITS.p)
})

export const envelopeSchema = z.object({
  format: z.literal("muninn-v1"),
  vaultId: z.uuid(),
  revision: z.int().check(z.minimum(1), z.maximum(1000000000)),
  kdf: z.enum(["PBKDF2-SHA256", "Argon2id"]),
  iterations: z.int().check(z.minimum(1), z.maximum(2000000)),
  argon2: z.optional(argon2ParamsSchema),
  salt: b64.check(z.length(24)),
  passwordBox: boxSchema,
  recoveryBox: boxSchema,
  dataBox: boxSchema
}).check(z.refine(
  // PBKDF2 всегда выводится с ITERATIONS: другое число в заголовке —
  // подмена или повреждение.
  e => e.kdf !== "PBKDF2-SHA256" || e.iterations === ITERATIONS,
  { message: "Недопустимые параметры защиты пароля в заголовке хранилища." }
))

type Box = z.output<typeof boxSchema>
export type Envelope = z.output<typeof envelopeSchema>

export interface V2State {
  // Настройки на момент синхронизации: общий предок для слияния.
  meta?: Pick<Vault,
    "searches" | "sectionPrefs" | "widgetKey" | "inboxKey"> & {
    folders?: Vault["folders"]
  }
  chunks?: string[]
  // Заметки, которые не открылись: ссылки сохраняются в манифесте.
  damaged?: {
    entry: { id: string; objectId: string; hash: string; at?: number; refs?: string[] }
    attachments: Record<string, string>
    thumbs: Record<string, string>
  }[]
  manifestId: string | null
  generation: number
  noteObjects: Record<string, {
    objectId: string
    hash: string
    // 0.5.0: когда версия записана и какие объекты вложений
    // ей принадлежат; нужны истории версий. Опционально.
    at?: number
    persistedAt?: number
    refs?: string[]
  }>
  attachments: Record<string, string>
  // 0.5.0: история версий заметок (noteId → версии), опционально.
  history?: Record<string, import("./history").VersionEntry[]>
}

export interface Session {
  key: CryptoKey
  envelope: Envelope
  vault: Vault
  v2?: V2State
  // 1.0.7: SHA-256 байтов заголовка, который сессия видела при
  // загрузке с сервера. CAS перезаписи заголовка отправляет
  // именно его, а не свежий хэш перед записью: смена пароля на
  // другом устройстве после загрузки даёт 409, а не тихую порчу.
  // Нет — сессия открыта из локального снимка без загрузки
  // заголовка; тогда перед записью серверный заголовок сверяется
  // с envelope сессии по полям обёрток.
  headerDigest?: string
}

async function importKey(bytes: Uint8Array) {
  return crypto.subtle.importKey(
    "raw",
    bytes,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  )
}

// Argon2id в Web Worker: главный поток не замирает на входе.
// Фолбэк — динамический импорт в главном потоке (тесты, старые
// браузеры без module workers); noble в стартовый бандл не попадает.
let argonWorker: Worker | null = null
let argonSeq = 0
const argonPending = new Map<number, {
  resolve: (bytes: Uint8Array) => void
  reject: (error: Error) => void
}>()

function argon2InWorker(
  password: string,
  salt: Uint8Array,
  params: { m: number; t: number; p: number }
): Promise<Uint8Array> {
  if (!argonWorker) {
    argonWorker = new Worker(
      new URL("./argon2.worker.ts", import.meta.url),
      { type: "module" }
    )
    argonWorker.onmessage = (event: MessageEvent) => {
      const { id, ok, buffer, message } = event.data as {
        id: number; ok: boolean; buffer?: ArrayBuffer; message?: string
      }
      const pending = argonPending.get(id)
      if (!pending) return
      argonPending.delete(id)
      if (ok && buffer) pending.resolve(new Uint8Array(buffer))
      else pending.reject(new Error(message || "Argon2 failed"))
    }
    argonWorker.onerror = () => {
      for (const pending of argonPending.values()) {
        pending.reject(new Error("Argon2 worker failed"))
      }
      argonPending.clear()
      argonWorker = null
    }
  }
  const id = ++argonSeq
  const saltCopy = salt.slice()
  return new Promise<Uint8Array>((resolve, reject) => {
    argonPending.set(id, { resolve, reject })
    argonWorker!.postMessage(
      { id, password, salt: saltCopy.buffer, ...params },
      [saltCopy.buffer as ArrayBuffer]
    )
  })
}

async function argon2Derive(
  password: string,
  salt: Uint8Array,
  params: { m: number; t: number; p: number }
): Promise<Uint8Array> {
  if (typeof Worker !== "undefined") {
    try {
      return await argon2InWorker(password, salt, params)
    } catch {
      // воркер не поднялся — честный фолбэк ниже
    }
  }
  const { argon2idAsync } = await import("@noble/hashes/argon2.js")
  return argon2idAsync(enc.encode(password), salt, {
    t: params.t, m: params.m, p: params.p, dkLen: 32
  })
}

async function passwordKey(
  password: string,
  salt: Uint8Array,
  kdf: KdfKind = "PBKDF2-SHA256",
  argon2Params: { m: number; t: number; p: number } = ARGON2_DEFAULT
) {
  if (kdf === "Argon2id") {
    const derived = await argon2Derive(password, salt, argon2Params)
    try {
      return await importKey(derived)
    } finally {
      derived.fill(0)
    }
  }

  const source = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  )

  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: ITERATIONS,
      hash: "SHA-256"
    },
    source,
    {
      name: "AES-GCM",
      length: 256
    },
    false,
    ["encrypt", "decrypt"]
  )
}

async function seal(
  key: CryptoKey,
  bytes: Uint8Array,
  context: string
): Promise<Box> {
  const iv = random(12)

  const cipher = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: enc.encode(context),
      tagLength: 128
    },
    key,
    bytes
  )

  return {
    iv: base64(iv),
    cipher: base64(new Uint8Array(cipher))
  }
}

async function unseal(
  key: CryptoKey,
  box: Box,
  context: string
) {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes64(box.iv),
      additionalData: enc.encode(context),
      tagLength: 128
    },
    key,
    bytes64(box.cipher)
  )

  return new Uint8Array(plain)
}

function serialize(vault: Vault) {
  const bytes = enc.encode(
    JSON.stringify(vaultSchema.parse(vault))
  )

  if (bytes.byteLength > MAX_DATA_BYTES) {
    throw new Error(
      "Резервная копия .muninn ограничена 16 МиБ; облачное хранилище v2 этого лимита не имеет."
    )
  }

  return bytes
}

function context(
  id: string,
  purpose: string
) {
  return "muninn-v1:" + id + ":" + purpose
}

export async function createVault(
  password: string,
  kdf: KdfKind = "Argon2id"
) {
  if (password.length < 12) {
    throw new Error("Минимум 12 символов.")
  }

  const vault = emptyVault()
  const rawKey = random(32)
  const rawRecovery = random(32)
  const salt = random(16)

  const recovery = Array.from(rawRecovery)
    .map(v => v.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{1,8}/g)!
    .join("-")

  try {
    const key = await importKey(rawKey)
    const passKey = await passwordKey(password, salt, kdf, ARGON2_DEFAULT)
    const recoverKey = await importKey(rawRecovery)

    const envelope: Envelope = {
      format: "muninn-v1",
      vaultId: vault.id,
      revision: 1,
      kdf,
      iterations: kdf === "Argon2id" ? ARGON2_DEFAULT.t : ITERATIONS,
      ...(kdf === "Argon2id" ? { argon2: { ...ARGON2_DEFAULT } } : {}),
      salt: base64(salt),

      passwordBox: await seal(
        passKey,
        rawKey,
        context(vault.id, "password")
      ),

      recoveryBox: await seal(
        recoverKey,
        rawKey,
        context(vault.id, "recovery")
      ),

      dataBox: await seal(
        key,
        serialize(vault),
        context(vault.id, "data:1")
      )
    }

    return {
      session: { key, envelope, vault },
      recovery
    }
  } finally {
    rawKey.fill(0)
    rawRecovery.fill(0)
  }
}

export async function unlockVault(
  envelope: Envelope,
  secret: string,
  recoveryMode = false,
  newPassword?: string
): Promise<Session> {
  const e = envelopeSchema.parse(envelope)

  let wrappingKey: CryptoKey

  if (recoveryMode) {
    const hex = secret.replace(/[\s-]/g, "")

    if (!/^[a-f0-9]{64}$/i.test(hex)) {
      throw new Error("Неверный формат ключа.")
    }

    const bytes = Uint8Array.from(
      hex.match(/../g)!,
      v => parseInt(v, 16)
    )

    try {
      wrappingKey = await importKey(bytes)
    } finally {
      bytes.fill(0)
    }
  } else {
    wrappingKey = await passwordKey(
      secret,
      bytes64(e.salt),
      e.kdf,
      e.argon2 ?? ARGON2_DEFAULT
    )
  }

  const raw = await unseal(
    wrappingKey,
    recoveryMode ? e.recoveryBox : e.passwordBox,
    context(
      e.vaultId,
      recoveryMode ? "recovery" : "password"
    )
  )

  try {
    const key = await importKey(raw)

    const bytes = await unseal(
      key,
      e.dataBox,
      context(e.vaultId, "data:" + e.revision)
    )

    const vault = vaultSchema.parse(
      JSON.parse(dec.decode(bytes))
    )

    bytes.fill(0)

    if (vault.id !== e.vaultId) {
      throw new Error("Неверный идентификатор.")
    }

    if (recoveryMode) {
      if (!newPassword || newPassword.length < 12) {
        throw new Error("Задайте новый пароль.")
      }

      const salt = random(16)
      const newKey = await passwordKey(
        newPassword,
        salt,
        "Argon2id",
        ARGON2_DEFAULT
      )

      const next: Envelope = {
        ...e,
        kdf: "Argon2id",
        iterations: ARGON2_DEFAULT.t,
        argon2: { ...ARGON2_DEFAULT },
        salt: base64(salt),
        passwordBox: await seal(
          newKey,
          raw,
          context(e.vaultId, "password")
        )
      }

      return encryptVault(
        { vault, key, envelope: next },
        vault
      )
    }

    return { key, envelope: e, vault }
  } finally {
    raw.fill(0)
  }
}

export async function encryptVault(
  session: Session,
  vault: Vault
): Promise<Session> {
  const revision = session.envelope.revision + 1

  const dataBox = await seal(
    session.key,
    serialize(vault),
    context(vault.id, "data:" + revision)
  )

  return {
    key: session.key,
    vault,
    envelope: {
      ...session.envelope,
      revision,
      dataBox
    }
  }
}

/**
 * Смена мастер-пароля и/или перевыпуск recovery-ключа.
 * Расшифровывает сырой ключ хранилища текущим паролем и
 * переупаковывает passwordBox (с новой солью) и опционально
 * recoveryBox — сами заметки и вложения перешифровывать не нужно.
 */
export async function rekeyEnvelope(
  envelope: Envelope,
  currentPassword: string,
  newPassword: string,
  rotateRecovery = false
): Promise<{ envelope: Envelope; recovery?: string }> {
  const e = envelopeSchema.parse(envelope)

  if (newPassword.length < 12) {
    throw new Error("Новый пароль должен быть не короче 12 символов.")
  }

  const currentPassKey = await passwordKey(
    currentPassword,
    bytes64(e.salt),
    e.kdf,
    e.argon2 ?? ARGON2_DEFAULT
  )

  let rawKey: Uint8Array
  try {
    rawKey = await unseal(
      currentPassKey,
      e.passwordBox,
      context(e.vaultId, "password")
    )
  } catch {
    throw new Error("Неверный текущий мастер-пароль.")
  }

  const rawRecovery = rotateRecovery ? random(32) : null

  try {
    const salt = random(16)
    const nextPassKey = await passwordKey(
      newPassword,
      salt,
      "Argon2id",
      ARGON2_DEFAULT
    )
    const passwordBox = await seal(
      nextPassKey,
      rawKey,
      context(e.vaultId, "password")
    )

    let recoveryBox = e.recoveryBox
    let recovery: string | undefined

    if (rawRecovery) {
      recovery = Array.from(rawRecovery)
        .map(v => v.toString(16).padStart(2, "0"))
        .join("")
        .match(/.{1,8}/g)!
        .join("-")
      const recoverKey = await importKey(rawRecovery)
      recoveryBox = await seal(
        recoverKey,
        rawKey,
        context(e.vaultId, "recovery")
      )
    }

    return {
      envelope: {
        ...e,
        kdf: "Argon2id",
        iterations: ARGON2_DEFAULT.t,
        argon2: { ...ARGON2_DEFAULT },
        salt: base64(salt),
        passwordBox,
        recoveryBox
      },
      recovery
    }
  } finally {
    rawKey.fill(0)
    rawRecovery?.fill(0)
  }
}

/**
 * Полная ротация 256-битного ключа хранилища (vaultKey):
 * проверяет текущий мастер-пароль, генерирует совершенно новый
 * случайный vaultKey и новый recovery-ключ, упаковывает их с
 * Argon2id и возвращает новую Session для перешифровки всех объектов v2.
 */
export async function rotateVaultKey(
  envelope: Envelope,
  currentPassword: string,
  newPassword: string,
  hydratedVault: Vault
): Promise<{ session: Session; recovery: string }> {
  const e = envelopeSchema.parse(envelope)
  if (newPassword.length < 12) {
    throw new Error("Пароль должен быть не короче 12 символов.")
  }

  const currentPassKey = await passwordKey(
    currentPassword,
    bytes64(e.salt),
    e.kdf,
    e.argon2 ?? ARGON2_DEFAULT
  )
  let oldRaw: Uint8Array
  try {
    oldRaw = await unseal(
      currentPassKey,
      e.passwordBox,
      context(e.vaultId, "password")
    )
  } catch {
    throw new Error("Неверный текущий мастер-пароль.")
  }
  oldRaw.fill(0)

  const freshRawKey = random(32)
  const freshRawRecovery = random(32)
  const salt = random(16)
  const recovery = Array.from(freshRawRecovery)
    .map(v => v.toString(16).padStart(2, "0"))
    .join("")
    .match(/.{1,8}/g)!
    .join("-")

  try {
    const newVaultKey = await importKey(freshRawKey)
    const nextPassKey = await passwordKey(
      newPassword,
      salt,
      "Argon2id",
      ARGON2_DEFAULT
    )
    const recoverKey = await importKey(freshRawRecovery)

    const emptyForHeader: Vault = {
      schemaVersion: 1,
      id: hydratedVault.id,
      notes: [],
      folders: hydratedVault.folders
    }
    const nextRevision = e.revision + 1
    const nextEnvelope: Envelope = {
      format: "muninn-v1",
      vaultId: hydratedVault.id,
      revision: nextRevision,
      kdf: "Argon2id",
      iterations: ARGON2_DEFAULT.t,
      argon2: { ...ARGON2_DEFAULT },
      salt: base64(salt),
      passwordBox: await seal(
        nextPassKey,
        freshRawKey,
        context(hydratedVault.id, "password")
      ),
      recoveryBox: await seal(
        recoverKey,
        freshRawKey,
        context(hydratedVault.id, "recovery")
      ),
      dataBox: await seal(
        newVaultKey,
        serialize(emptyForHeader),
        context(hydratedVault.id, "data:" + nextRevision)
      )
    }

    return {
      session: {
        key: newVaultKey,
        envelope: nextEnvelope,
        vault: hydratedVault
      },
      recovery
    }
  } finally {
    freshRawKey.fill(0)
    freshRawRecovery.fill(0)
  }
}

/**
 * Только ключ хранилища из passwordBox/recoveryBox, без dataBox.
 * В v2 данные живут в объектах, а dataBox заголовка — пустышка, чья
 * привязка к revision расходится после синхронизаций (session.envelope
 * получает номер поколения). Поэтому облако и копии открываются так.
 */
export async function unwrapVaultKey(
  envelope: Envelope,
  secret: string,
  recoveryMode = false,
  newPassword?: string
): Promise<{ key: CryptoKey; envelope: Envelope }> {
  const e = envelopeSchema.parse(envelope)
  let wrappingKey: CryptoKey

  if (recoveryMode) {
    const hex = secret.replace(/[\s-]/g, "")
    if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error("Неверный формат ключа.")
    const bytes = Uint8Array.from(hex.match(/../g)!, v => parseInt(v, 16))
    try {
      wrappingKey = await importKey(bytes)
    } finally {
      bytes.fill(0)
    }
  } else {
    wrappingKey = await passwordKey(
      secret, bytes64(e.salt), e.kdf, e.argon2 ?? ARGON2_DEFAULT)
  }

  const raw = await unseal(
    wrappingKey,
    recoveryMode ? e.recoveryBox : e.passwordBox,
    context(e.vaultId, recoveryMode ? "recovery" : "password"))

  try {
    const key = await importKey(raw)
    if (!recoveryMode || newPassword === undefined) return { key, envelope: e }
    if (newPassword.length < 12) throw new Error("Задайте новый пароль.")
    const salt = random(16)
    const passKey = await passwordKey(newPassword, salt, "Argon2id", ARGON2_DEFAULT)
    return {
      key,
      envelope: await sealHeader(key, {
        ...e,
        kdf: "Argon2id",
        iterations: ARGON2_DEFAULT.t,
        argon2: { ...ARGON2_DEFAULT },
        salt: base64(salt),
        passwordBox: await seal(passKey, raw, context(e.vaultId, "password"))
      })
    }
  } finally {
    raw.fill(0)
  }
}

/**
 * 1.0.29 QR-сопряжение: сырой ключ хранилища после проверки
 * мастер-пароля локальной распаковкой passwordBox. Вызывающий обязан
 * занулить байты после шифрования пакета новому устройству и не
 * хранить их дольше жизни кода сопряжения.
 */
export async function exportVaultKeyForPairing(
  envelope: Envelope,
secret: string
): Promise<Uint8Array> {
  const e = envelopeSchema.parse(envelope)
  const wrappingKey = await passwordKey(
    secret, bytes64(e.salt), e.kdf, e.argon2 ?? ARGON2_DEFAULT)
  const raw = await unseal(
    wrappingKey, e.passwordBox, context(e.vaultId, "password"))
  if (raw.length !== 32) {
    raw.fill(0)
    throw new Error("Повреждённый заголовок хранилища.")
  }
  return raw
}

// Ключ, полученный сопряжением: сразу неизвлекаемый CryptoKey,
// как после обычного входа по паролю.
export async function importVaultKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error("Некорректный ключ хранилища.")
  return importKey(raw)
}

/**
 * Заголовок, у которого dataBox соответствует revision: его откроет и
 * unlockVault прежних клиентов. Внутри только пустое хранилище.
 */
export async function sealHeader(
  key: CryptoKey,
  envelope: Envelope
): Promise<Envelope> {
  return {
    ...envelope,
    dataBox: await seal(
      key,
      serialize({ schemaVersion: 1, id: envelope.vaultId, notes: [], folders: [] }),
      context(envelope.vaultId, "data:" + envelope.revision))
  }
}

// 1.0.9: заголовок от того же ключа хранилища? dataBox каждый раз
// перепечатывается со случайным IV, сравнивать байты нельзя, а
// расшифровка ключом сессии отличает смену пароля (ключ тот же)
// от полной ротации (ключ другой, сессию надо переоткрывать).
export async function headerMatchesKey(
  envelope: Envelope, key: CryptoKey
): Promise<boolean> {
  try {
    await unseal(key, envelope.dataBox,
      context(envelope.vaultId, "data:" + envelope.revision))
    return true
  } catch {
    return false
  }
}
