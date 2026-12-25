// Минимальные декларации Cloudflare Workers в объёме использования
// воркером Muninn. Пакет @cloudflare/workers-types в проекте не
// установлен; тянуть зависимость ради четырёх файлов не стали.
// Если понадобится полный API — заменить этот файл пакетом.

interface KVNamespace {
  get(key: string, type?: "arrayBuffer"): Promise<ArrayBuffer | string | null>
  put(
    key: string,
    value: string | ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<void>
  delete(key: string): Promise<void>
}

interface R2ObjectBody {
  arrayBuffer(): Promise<ArrayBuffer>
}

interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>
  put(
    key: string,
    value: string | ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>
  delete(key: string): Promise<void>
}

interface D1Result<T = Record<string, unknown>> {
  results?: T[]
  success?: boolean
  meta: { changes: number; [key: string]: unknown }
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>
}

interface D1Database {
  prepare(query: string): D1PreparedStatement
}

// В тестах ctx может быть пустым объектом: код проверяет waitUntil.
interface ExecutionContext {
  waitUntil?(promise: Promise<unknown>): void
  passThroughOnException?(): void
}

interface Fetcher {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
}

interface DurableObjectStub {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>
}

interface DurableObjectNamespace {
  idFromName(name: string): unknown
  get(id: unknown): DurableObjectStub
}

// Edge Cache: caches.default есть только в Workers, в DOM lib его нет.
interface CacheStorage {
  default: Cache
}

// Расширение Workers поверх стандартного WebCrypto.
interface SubtleCrypto {
  timingSafeEqual(a: ArrayBuffer | Uint8Array, b: ArrayBuffer | Uint8Array): boolean
}
