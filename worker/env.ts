// Глобальные типы Workers, импортировать из них нечего.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./types.d.ts" />

// Окружение воркера: биндинги и секреты по факту использования.
// Значения секретов задаются в Cloudflare и в код не попадают.

export interface Env {
  // Биндинги
  DB: D1Database
  VAULT: KVNamespace | R2Bucket
  // Статика Pages; в тестах фейковое окружение может её не давать.
  ASSETS?: Fetcher
  // Опциональный signal-воркер: namespace Durable Object или
  // service binding (см. signalFetch в index.ts).
  SIGNAL?: DurableObjectNamespace | Fetcher

  // Главный ключ доступа
  MUNINN_ACCESS_TOKEN?: string

  // Выбор хранилищ шифротекста: "s3" | "webdav"
  BLOB_BULK?: string
  BLOB_MIRROR?: string
  BLOB_PRIMARY?: string
  NOTES_DB?: string

  // S3-совместимое хранилище
  S3_ENDPOINT?: string
  S3_BUCKET?: string
  S3_ACCESS_KEY_ID?: string
  S3_SECRET_ACCESS_KEY?: string
  S3_REGION?: string
  S3_PREFIX?: string

  // WebDAV-хранилище
  WEBDAV_URL?: string
  WEBDAV_USER?: string
  WEBDAV_PASSWORD?: string
  WEBDAV_PREFIX?: string

  // Учёт хранилища для интерфейса
  MUNINN_STORAGE_BUDGET_BYTES?: string
  MUNINN_STORAGE_PROVIDER?: string
}

// Байты зашифрованного объекта: хранилища отдают ArrayBuffer или
// Uint8Array (D1 BLOB), потребителям важен только набор байтов.
export type Bytes = Uint8Array | ArrayBuffer

export type AccessScope = "full" | "inbox" | "widget"

export interface Access {
  scope: AccessScope
  deviceId: string | null
  // 1.0.15 (H3): true только у главного ключа доступа. Full-токен
  // доверенного устройства — scope "full" без admin: синхронизация
  // ему разрешена, админ-операции и cleanup зеркала — нет.
  admin?: boolean
}
