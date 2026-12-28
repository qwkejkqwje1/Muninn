// Слой хранения шифротекста.
//
// Воркер хранит только непрозрачные зашифрованные объекты под
// случайными id, поэтому любой объект можно положить в любое
// key-value/файловое хранилище, не меняя клиента и формат данных.
//
// Роли хранилищ:
//   primary — биндинг VAULT (Workers KV или R2), как раньше;
//   bulk    — необязательное место для тяжёлых вложений
//             (даёт «лишнее» место: KV и D1 остаются для заметок);
//   mirror  — необязательная копия всего: вторая независимая
//             точка восстановления на другом провайдере.
//
// Выбор: переменные BLOB_BULK и BLOB_MIRROR = "s3" | "webdav".
// BLOB_PRIMARY = "s3" | "webdav" уводит и мелкие объекты (заметки,
// манифест, заголовок) во внешнее хранилище мимо биндинга VAULT:
// бесплатный Workers KV даёт лишь 1 000 записей/сутки, импорт тысяч
// заметок его пробивает, а WebDAV/S3 такого дневного лимита не имеют.
// Старые объекты из KV при этом по-прежнему находятся чтением по
// очереди; новая копия в KV не пишется.
// Доступы — секреты окружения, в браузер не попадают никогда.
//
//   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
//   S3_REGION (по умолчанию "auto"), S3_PREFIX (по умолчанию "muninn/")
//   WEBDAV_URL, WEBDAV_USER, WEBDAV_PASSWORD,
//   WEBDAV_PREFIX (по умолчанию "muninn/")
//
// Целостность проверяет вызывающий (SHA-256 из D1): если реплика
// повреждена или отсутствует, читается следующая.

import type { Bytes, Env } from "./env.js"

const enc = new TextEncoder()

// Одно хранилище шифротекста: primary, bulk, mirror или D1.
export interface BlobStore {
  name: string
  provider?: string
  endpoint?: string
  get(key: string): Promise<Bytes | null>
  put(key: string, bytes: Bytes): Promise<void>
  has(key: string): Promise<boolean>
  delete(key: string): Promise<void>
  probe?(): Promise<ProbeResult>
  // Сырой XML со списком объектов: разбирает клиент, чтобы не тратить
  // CPU воркера.
  list?(token: string | null): Promise<Response>
}

export interface ProbeResult {
  ok: boolean
  provider: string
  endpoint: string
  status: number
  latencyMs: number
  message: string
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
}

async function sha256Hex(data: BufferSource): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", data))
}

async function hmac(
  key: Uint8Array, data: string | Uint8Array
): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey(
    "raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return new Uint8Array(await crypto.subtle.sign(
    "HMAC", imported, typeof data === "string" ? enc.encode(data) : data))
}

function encodeKey(key: string): string {
  return key.split("/").map(part =>
    encodeURIComponent(part).replace(
      /[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase())
  ).join("/")
}

function cleanPrefix(prefix: string | undefined, fallback: string): string {
  const value = (prefix ?? fallback).replace(/^\/+/, "")
  return value && !value.endsWith("/") ? value + "/" : value
}

function requireHttps(url: string, name: string): URL {
  const parsed = new URL(url)
  const local = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1"
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(name + ": разрешён только https.")
  }
  return parsed
}

// ───────────────────────── AWS Signature V4 ─────────────────────────

export interface SignV4Options {
  method: string
  url: string
  headers?: Record<string, string>
  payloadHash: string
  accessKeyId: string
  secretAccessKey: string
  region: string
  service?: string
  now?: Date
}

export async function signV4({
  method, url, headers = {}, payloadHash,
  accessKeyId, secretAccessKey, region, service = "s3", now = new Date()
}: SignV4Options): Promise<Record<string, string>> {
  const target = new URL(url)
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, "")
  const day = stamp.slice(0, 8)

  const all: Record<string, string> = {
    ...headers,
    host: target.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": stamp
  }

  const names = Object.keys(all).map(n => n.toLowerCase()).sort()
  const lowered = Object.fromEntries(
    Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]))
  const canonicalHeaders =
    names.map(n => n + ":" + lowered[n] + "\n").join("")
  const signedHeaders = names.join(";")

  const query = [...target.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map(([k, v]) => k + "=" + v).join("&")

  const canonical = [
    method, target.pathname, query,
    canonicalHeaders, signedHeaders, payloadHash
  ].join("\n")

  const scope = `${day}/${region}/${service}/aws4_request`
  const toSign = [
    "AWS4-HMAC-SHA256", stamp, scope,
    await sha256Hex(enc.encode(canonical))
  ].join("\n")

  let key = await hmac(enc.encode("AWS4" + secretAccessKey), day)
  key = await hmac(key, region)
  key = await hmac(key, service)
  key = await hmac(key, "aws4_request")
  const signature = hex(await hmac(key, toSign))

  return {
    ...all,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`
  }
}

// ───────────────────────── S3-совместимое ─────────────────────────
// Cloudflare R2 (S3 API), Backblaze B2, Wasabi, MinIO, Storj и т.д.

export function s3Store(env: Env, fetcher: Fetcher = fetch): BlobStore {
  const needed = [
    // имена полей Env для проверки заполненности
    "S3_ENDPOINT", "S3_BUCKET",
    "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"
  ]
  const missing = needed.filter(name => !env[name as keyof Env])
  if (missing.length) {
    throw new Error("S3: не заданы " + missing.join(", "))
  }
  const endpoint = requireHttps(env.S3_ENDPOINT!, "S3").origin
  const region = env.S3_REGION || "auto"
  const prefix = cleanPrefix(env.S3_PREFIX, "muninn/")

  const urlFor = (key: string): string =>
    `${endpoint}/${encodeURIComponent(env.S3_BUCKET!)}/` +
    encodeKey(prefix + key)

  async function call(
    method: string, key: string, body?: Bytes
  ): Promise<Response> {
    const url = urlFor(key)
    const payloadHash = body
      ? await sha256Hex(body)
      : await sha256Hex(new Uint8Array(0))
    const headers = await signV4({
      method, url, payloadHash, region,
      headers: body ? { "content-type": "application/octet-stream" } : {},
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!
    })
    delete headers.host
    return fetcher(url, { method, headers, body: body as BodyInit })
  }

  return {
    name: "s3",

    async get(key: string) {
      const response = await call("GET", key)
      if (response.status === 404) return null
      if (!response.ok) throw new Error("S3 GET " + response.status)
      return response.arrayBuffer()
    },

    async put(key: string, bytes: Bytes) {
      const response = await call("PUT", key, bytes)
      if (!response.ok) throw new Error("S3 PUT " + response.status)
    },

    // ListObjectsV2: до 1000 ключей на страницу.
    async list(token: string | null) {
      const url = `${endpoint}/${encodeURIComponent(env.S3_BUCKET!)}` +
        "?list-type=2&prefix=" + encodeURIComponent(prefix + "objects/") +
        (token ? "&continuation-token=" + encodeURIComponent(token) : "")
      const headers = await signV4({
        method: "GET", url, region,
        payloadHash: await sha256Hex(new Uint8Array(0)),
        accessKeyId: env.S3_ACCESS_KEY_ID!,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY!
      })
      delete headers.host
      const response = await fetcher(url, { method: "GET", headers })
      if (!response.ok) throw new Error("S3 LIST " + response.status)
      return response
    },

    async has(key: string) {
      const response = await call("HEAD", key)
      if (response.status === 404) return false
      if (!response.ok) throw new Error("S3 HEAD " + response.status)
      return true
    },

    async delete(key: string) {
      const response = await call("DELETE", key)
      if (!response.ok && response.status !== 404) {
        throw new Error("S3 DELETE " + response.status)
      }
    }
  }
}

// ───────────────────────── WebDAV ─────────────────────────
// Koofr, Nextcloud, ownCloud, Яндекс.Диск, pCloud, Box, NAS.
// Koofr: WEBDAV_URL=https://app.koofr.net/dav/Koofr (регистр пути
// важен), USER — email аккаунта, PASSWORD — пароль приложения из
// Preferences → Password; папка muninn/ создаётся MKCOL при первой
// записи. Используются только PUT/GET/HEAD/DELETE/MKCOL + Basic
// auth, PROPFIND не нужен.

function normalizeWebdavBase(rawUrl: string): string {
  const parsed = requireHttps(rawUrl, "WebDAV")
  let href = parsed.href.replace(/\/+$/, "")
  // Частая опечатка у Koofr: /dav/koofr вместо /dav/Koofr (регистр важен).
  if (parsed.hostname === "app.koofr.net") {
    href = href.replace(/\/dav\/koofr(\/|$)/i, "/dav/Koofr$1")
  }
  return href
}

const RETRYABLE_WEBDAV = new Set([429, 500, 502, 503, 504])

function sleepMs(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function webdavStore(env: Env, fetcher: Fetcher = fetch): BlobStore {
  const missing = ["WEBDAV_URL", "WEBDAV_USER", "WEBDAV_PASSWORD"]
    .filter(name => !env[name as keyof Env])
  if (missing.length) {
    throw new Error("WebDAV: не заданы " + missing.join(", "))
  }
  const base = normalizeWebdavBase(env.WEBDAV_URL!)
  const isKoofr = base.includes("app.koofr.net")
  const prefix = cleanPrefix(env.WEBDAV_PREFIX, "muninn/")
  const auth = "Basic " + btoa(
    String.fromCharCode(...enc.encode(
      env.WEBDAV_USER + ":" + env.WEBDAV_PASSWORD)))
  const made = new Set<string>()
  const inFlightDirs = new Map<string, Promise<void>>()

  const urlFor = (key: string): string => `${base}/${encodeKey(prefix + key)}`

  async function call(
    method: string, url: string, body?: Bytes,
    extra: Record<string, string> = {}, timeoutMs = 20000
  ): Promise<Response> {
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetcher(url, {
          method,
          headers: {
            Authorization: auth,
            ...(body ? { "Content-Type": "application/octet-stream" } : {}),
            ...extra
          },
          body: body as BodyInit,
          signal: AbortSignal.timeout(timeoutMs)
        })
        if (!RETRYABLE_WEBDAV.has(response.status) || attempt === 2) {
          return response
        }
        const retryAfter = Number(response.headers?.get?.("retry-after"))
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 4000)
          : 250 * Math.pow(2, attempt)
        await sleepMs(wait)
      } catch (err) {
        lastError = err
        if (attempt === 2) throw err
        await sleepMs(250 * Math.pow(2, attempt))
      }
    }
    throw lastError ?? new Error("WebDAV request failed")
  }

  // WebDAV не создаёт родительские каталоги сам: 409 на PUT —
  // создаём цепочку MKCOL (с дедупликацией параллельных вызовов) и повторяем.
  async function ensureDirs(key: string): Promise<void> {
    const parts = (prefix + key).split("/").slice(0, -1)
    let path = ""
    for (const part of parts) {
      path += (path ? "/" : "") + part
      if (made.has(path)) continue
      let pending = inFlightDirs.get(path)
      if (!pending) {
        const dirPath = path
        pending = (async () => {
          const response = await call("MKCOL", `${base}/${encodeKey(dirPath)}/`)
          // 201 создан, 405 уже есть, 301/302 — сервер добавил слэш.
          if (![201, 405, 301, 302, 200].includes(response.status)) {
            throw new Error("WebDAV MKCOL " + response.status)
          }
          made.add(dirPath)
        })().finally(() => {
          inFlightDirs.delete(dirPath)
        })
        inFlightDirs.set(dirPath, pending)
      }
      await pending
    }
  }

  return {
    name: "webdav",
    provider: isKoofr ? "koofr" : "webdav",
    endpoint: base,

    async get(key: string) {
      const response = await call("GET", urlFor(key))
      if (response.status === 404) return null
      if (!response.ok) throw new Error("WebDAV GET " + response.status)
      return response.arrayBuffer()
    },

    async put(key: string, bytes: Bytes) {
      let response = await call("PUT", urlFor(key), bytes)
      if (response.status === 409 || response.status === 404) {
        await ensureDirs(key)
        response = await call("PUT", urlFor(key), bytes)
      }
      if (!response.ok) throw new Error("WebDAV PUT " + response.status)
    },

    async has(key: string) {
      const response = await call("HEAD", urlFor(key))
      if (response.status === 404) return false
      if (!response.ok) throw new Error("WebDAV HEAD " + response.status)
      return true
    },

    async delete(key: string) {
      const response = await call("DELETE", urlFor(key))
      if (!response.ok && response.status !== 404) {
        throw new Error("WebDAV DELETE " + response.status)
      }
    },

    // Один PROPFIND отдаёт все файлы папки objects/ с размерами.
    async list() {
      const response = await call("PROPFIND",
        `${base}/${encodeKey(prefix + "objects")}/`,
        undefined, { Depth: "1" }, 60000)
      // Папки ещё нет — зеркало пустое.
      if (response.status === 404) {
        return new Response('<multistatus xmlns="DAV:"/>')
      }
      if (!response.ok) throw new Error("WebDAV PROPFIND " + response.status)
      return response
    },

    async probe() {
      const started = Date.now()
      const dirUrl = `${base}/${encodeKey(prefix.replace(/\/+$/, ""))}/`
      const head = await call("HEAD", dirUrl)
      if (head.status === 401 || head.status === 403) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: isKoofr
            ? "Отказ авторизации (401/403): для Koofr нужен пароль приложения из Preferences → Password, а не основной пароль аккаунта."
            : "Отказ авторизации WebDAV (" + head.status + "). Проверьте WEBDAV_USER и WEBDAV_PASSWORD."
        }
      }
      if (head.status === 404) {
        // Пробуем создать рабочую папку muninn/ через MKCOL
        const mk = await call("MKCOL", dirUrl)
        if (![200, 201, 301, 302, 405].includes(mk.status)) {
          return {
            ok: false,
            provider: isKoofr ? "koofr" : "webdav",
            endpoint: base,
            status: mk.status,
            latencyMs: Date.now() - started,
            message: isKoofr
              ? "Не удалось открыть каталог Koofr (" + mk.status + "). Проверьте WEBDAV_URL = https://app.koofr.net/dav/Koofr (регистр важен)."
              : "Каталог WebDAV недоступен (MKCOL " + mk.status + ")."
          }
        }
      } else if (!head.ok && ![200, 204, 301, 302, 405].includes(head.status)) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: "WebDAV вернул статус " + head.status
        }
      }
      return {
        ok: true,
        provider: isKoofr ? "koofr" : "webdav",
        endpoint: base,
        status: head.status,
        latencyMs: Date.now() - started,
        message: isKoofr
          ? "Koofr WebDAV подключён и готов к работе (Edge-кэш активен)."
          : "WebDAV подключён и готов к работе."
      }
    }
  }
}

// ───────────────────────── primary: KV / R2 ─────────────────────────

export function bindingStore(binding: KVNamespace | R2Bucket): BlobStore {
  return {
    name: "primary",

    async get(key: string) {
      const value = await (binding as KVNamespace).get(key, "arrayBuffer")
        .catch(() => (binding as R2Bucket).get(key))
      if (!value) return null
      if (value instanceof ArrayBuffer) return value
      if (typeof (value as R2ObjectBody).arrayBuffer === "function") {
        return (value as R2ObjectBody).arrayBuffer()
      }
      return null
    },

    async put(key: string, bytes: Bytes) {
      try {
        await binding.put(key, bytes as Uint8Array, {
          httpMetadata: { contentType: "application/octet-stream" }
        })
      } catch {
        await binding.put(key, bytes as Uint8Array)
      }
    },

    async has(key: string) {
      return (await this.get(key)) !== null
    },

    async delete(key: string) {
      await binding.delete(key)
    }
  }
}

// ───────────────────────── сборка из окружения ─────────────────────────

const BUILDERS: Record<string, (env: Env, fetcher: Fetcher) => BlobStore> =
  { s3: s3Store, webdav: webdavStore }

function external(
  env: Env, role: "BLOB_BULK" | "BLOB_MIRROR" | "BLOB_PRIMARY", fetcher: Fetcher
): BlobStore | null {
  const choice = String(env[role] || "").toLowerCase()
  if (!choice) return null
  const build = BUILDERS[choice]
  if (!build) throw new Error(role + ": неизвестный провайдер " + choice)
  return build(env, fetcher)
}

// Порог для bulk: мелкие объекты (заметки, манифест) остаются
// в primary — там они читаются быстрее всего.
export function isBulkKind(kind: string | undefined): boolean {
  return kind === "attachment"
}

// Заметки и манифесты в D1: 100 000 записей строк в сутки против
// 1 000 записей KV. Предел строки 2 МБ: крупнее уйдёт в запасное место.
// Таблица blobs создаётся миграцией 0007.
function d1Store(db: D1Database): BlobStore {
  const query = (sql: string, ...args: unknown[]): D1PreparedStatement =>
    db.prepare(sql).bind(...args)
  return {
    name: "d1",
    async get(key: string) {
      const row = await (query(
        "SELECT data FROM blobs WHERE key = ?", key)).first<{ data: ArrayBuffer }>()
      return row ? new Uint8Array(row.data) : null
    },
    async has(key: string) {
      const row = await (query(
        "SELECT 1 AS present FROM blobs WHERE key = ?", key)).first()
      return Boolean(row)
    },
    async put(key: string, bytes: Bytes) {
      if (bytes.byteLength > 1_900_000) throw new Error("Объект велик для D1.")
      await (query(
        "INSERT OR REPLACE INTO blobs (key, data) VALUES (?, ?)",
        key, (bytes as Uint8Array).slice().buffer)).run()
    },
    async delete(key: string) {
      await (query("DELETE FROM blobs WHERE key = ?", key)).run()
    }
  }
}

export interface BlobStoreSet {
  describe(): { primary: string; bulk: string | null; mirror: string | null }
  // Физическое наличие пачки объектов в пределах budget обращений
  // к KV/S3/WebDAV. deferred — на что бюджета не хватило.
  locate(
    items: { key: string; kind: string }[], budget: number
  ): Promise<{ present: Set<string>; deferred: string[] }>
  has(key: string, kind?: string): Promise<boolean>
  get(
    key: string, kind?: string,
    verify?: (bytes: Bytes) => Promise<boolean>
  ): Promise<{ bytes: Bytes | null; from: string | null; failedIntegrity: boolean }>
  put(
    key: string, bytes: Bytes, kind?: string
  ): Promise<{ mirrorOk: boolean; wrote: string; spilled: boolean }>
  // keepMirror (1.0.15, H3): cleanup full-токеном не удаляет копию
  // из зеркала — зеркало остаётся точкой восстановления, которую
  // обычный GC доверенного устройства уничтожить не может.
  deleteDetailed(key: string, options?: { keepMirror?: boolean }): Promise<{
    ok: boolean
    failed: { store: string; message: string }[]
  }>
  delete(key: string): Promise<void>
  syncMirror(
    entries: MirrorEntry[],
    verifyFor: (sha: string) => (bytes: Bytes) => Promise<boolean>
  ): Promise<{
    enabled: boolean; copied: number; present: number
    failed: number; firstError: string | null
    errors: { key: string; message: string }[]
  }>
  // null — зеркало не подключено.
  listMirror(token: string | null):
    Promise<{ provider: string; response: Response } | null>
  putMirror(key: string, bytes: Bytes): Promise<boolean>
}

export interface MirrorEntry {
  key: string
  kind: string
  sha: string
  // Файл в зеркале есть, но другого размера: переписать.
  replace?: boolean
}

export function createBlobStore(
  env: Env, fetcher: Fetcher = fetch
): BlobStoreSet {
  const primary = bindingStore(env.VAULT)
  const bulk = external(env, "BLOB_BULK", fetcher)
  const mirror = external(env, "BLOB_MIRROR", fetcher)
  const externalPrimary = external(env, "BLOB_PRIMARY", fetcher)
  const d1 = env.NOTES_DB === "d1" && env.DB ? d1Store(env.DB) : null
  const notesStore = externalPrimary || primary
  const storeFor = (kind: string | undefined): BlobStore =>
    d1 && (kind === "note" || kind === "manifest") ? d1 : notesStore

  // Порядок чтения: где объект должен лежать по правилам, затем
  // всё остальное. Так старые объекты (до включения bulk) находятся.
  function readOrder(kind: string | undefined): BlobStore[] {
    const order: (BlobStore | null)[] = isBulkKind(kind) && bulk
      ? [bulk, primary, mirror]
      : [storeFor(kind), d1, notesStore, primary, bulk, mirror]
    return [...new Set(order.filter((s): s is BlobStore => Boolean(s)))]
  }

  return {
    describe() {
      return {
        primary: d1 ? "d1"
          : externalPrimary ? externalPrimary.name : "kv-or-r2",
        bulk: bulk ? bulk.name : null,
        mirror: mirror ? mirror.name : null
      }
    },

    // Есть ли объект хоть в одном месте. Если ни одно хранилище его
    // не подтвердило и хотя бы одно не ответило — это ошибка, а не «нет».
    async has(key: string, kind?: string) {
      let failure: unknown = null
      for (const store of readOrder(kind)) {
        try {
          if (await store.has(key)) return true
        } catch (error) {
          failure = error
        }
      }
      if (failure) throw failure
      return false
    },

    // Не подтверждённое (нет нигде или хранилище не ответило) не
    // попадает ни в present, ни в deferred: клиент зальёт объект, а
    // PUT с dedup проверит его ещё раз.
    async locate(items: { key: string; kind: string }[], budget: number) {
      const present = new Set<string>()
      const deferred: string[] = []
      // D1 отвечает про всю пачку разом (до 100 параметров на запрос).
      if (d1) {
        for (let i = 0; i < items.length; i += 80) {
          const keys = items.slice(i, i + 80).map(item => item.key)
          const { results } = await env.DB.prepare(
            "SELECT key FROM blobs WHERE key IN (" +
            keys.map(() => "?").join(",") + ")"
          ).bind(...keys).all<{ key: string }>()
          for (const row of results ?? []) present.add(row.key)
        }
      }
      const rest = items.filter(item => !present.has(item.key))
      // Не ответившее хранилище больше не спрашиваем: у WebDAV это
      // повторы и таймауты на каждый объект.
      const down = new Set<string>()
      let left = budget
      let next = 0
      const worker = async () => {
        while (next < rest.length) {
          const { key, kind } = rest[next++]
          // bulk и mirror на одном провайдере — это один и тот же файл.
          const stores = [...new Map(readOrder(kind)
            .filter(s => s !== d1 && !down.has(s.name))
            .map(s => [s.name, s] as const)).values()]
          if (stores.length > left) { deferred.push(key); continue }
          left -= stores.length
          let asked = 0
          for (const store of stores) {
            asked++
            try {
              if (await store.has(key)) { present.add(key); break }
            } catch {
              down.add(store.name)
            }
          }
          left += stores.length - asked
        }
      }
      await Promise.all(Array.from(
        { length: Math.min(6, rest.length) }, worker))
      return { present, deferred }
    },

    // verify(bytes) → boolean: проверка SHA-256 из D1. Повреждённая
    // или отсутствующая реплика не останавливает чтение.
    async get(key: string, kind?: string, verify?: (bytes: Bytes) => Promise<boolean>) {
      let last: string | null = null
      for (const store of readOrder(kind)) {
        try {
          const bytes = await store.get(key)
          if (!bytes) continue
          if (verify && !(await verify(bytes))) {
            last = "integrity"
            continue
          }
          return { bytes, from: store.name, failedIntegrity: last === "integrity" }
        } catch {
          last = "unavailable"
        }
      }
      return { bytes: null, from: null, failedIntegrity: last === "integrity" }
    },

    // Запись в основное место обязательна; зеркало — по возможности.
    // mirrorOk=false сообщает, что копию нужно догнать синхронизацией.
    // Если основное место отказало (например, исчерпан дневной лимит
    // записей Workers KV — 1000/сутки на бесплатном плане, а импорт
    // Keep это тысячи объектов), объект пишется в bulk/зеркало, чтобы
    // синхронизация не вставала целиком: чтение и так проверяет все
    // хранилища по очереди. Копия в primary при этом отсутствует,
    // пока объект не перезапишут.
    async put(key: string, bytes: Bytes, kind?: string) {
      const main = isBulkKind(kind) && bulk ? bulk : storeFor(kind)
      let wrote: BlobStore | null = null
      let mainError: unknown = null
      // Зеркало пишем параллельно с основным, а не после него:
      // последовательный PUT в Koofr удваивал время каждой заметки.
      const mirrorPromise = mirror && mirror.name !== main.name
        ? mirror.put(key, bytes).then(() => true, () => false)
        : null
      try {
        await main.put(key, bytes)
        wrote = main
      } catch (error) {
        mainError = error
        for (const fallback of [bulk, mirror, notesStore, primary] as (BlobStore | null)[]) {
          if (!fallback || fallback === main) continue
          if (wrote && fallback.name === wrote.name) continue
          try {
            await fallback.put(key, bytes)
            wrote = fallback
            break
          } catch { /* пробуем следующее хранилище */ }
        }
        if (!wrote) throw mainError
      }
      let mirrorOk = true
      if (mirrorPromise) {
        mirrorOk = await mirrorPromise
      } else if (mirror && mirror.name !== wrote.name) {
        try { await mirror.put(key, bytes) } catch { mirrorOk = false }
      }
      return { mirrorOk, wrote: wrote!.name, spilled: wrote !== main }
    },

    // Удаление с отчётом: сборка мусора должна знать, какое
    // хранилище отказало, чтобы вернуть объект в реестр и
    // повторить позже, а не потерять сироту навсегда.
    async deleteDetailed(key: string, options?: { keepMirror?: boolean }) {
      // bulk/mirror/primary могут быть одним провайдером (Koofr):
      // удаляем по одному разу на провайдера и параллельно, иначе
      // сборка мусора тысяч объектов идёт по два DELETE в Koofr
      // на каждый объект строго последовательно.
      // keepMirror: зеркало из списка исключается. Если провайдер
      // зеркала совпадает с основным/bulk, файл физически один на
      // обе роли и удалится как основной — независимой копии в
      // такой конфигурации нет в принципе.
      const roles = options?.keepMirror
        ? [d1, primary, bulk, externalPrimary]
        : [d1, primary, bulk, mirror, externalPrimary]
      const stores = [...new Map(
        roles
          .filter((s): s is BlobStore => Boolean(s))
          .map(store => [store.name, store] as const)
      ).values()]
      const results = await Promise.all(stores.map(async store => {
        try {
          await store.delete(key)
          return null
        } catch (error) {
          return {
            store: store.name,
            message: String((error as Error)?.message || error).slice(0, 160)
          }
        }
      }))
      const failed = results.filter(
        (r): r is { store: string; message: string } => Boolean(r))
      return { ok: failed.length === 0, failed }
    },

    async delete(key: string) {
      await this.deleteDetailed(key)
    },

    async listMirror(token: string | null) {
      if (!mirror?.list) return null
      return { provider: mirror.name, response: await mirror.list(token) }
    },

    async putMirror(key: string, bytes: Bytes) {
      if (!mirror) return false
      await mirror.put(key, bytes)
      return true
    },

    // Догнать зеркало: копирует только то, чего в нём нет. «Уже есть»
    // говорится только после ответа самого зеркала, не по настройкам.
    async syncMirror(
      entries: MirrorEntry[],
      verifyFor: (sha: string) => (bytes: Bytes) => Promise<boolean>
    ) {
      const errors: { key: string; message: string }[] = []
      if (!mirror) {
        return {
          enabled: false, copied: 0, present: 0, failed: 0,
          firstError: null, errors
        }
      }
      let copied = 0, present = 0
      let next = 0
      const worker = async () => {
        while (next < entries.length) {
          const { key, kind, sha, replace } = entries[next++]
          try {
            if (!replace && await mirror.has(key)) { present++; continue }
            const found = await this.get(key, kind, verifyFor(sha))
            if (!found.bytes) {
              errors.push({
                key, message: "нет исправной копии ни в одном хранилище"
              })
              continue
            }
            // Прочитано из самого зеркала и SHA-256 сошёлся.
            if (found.from === mirror.name) { present++; continue }
            await mirror.put(key, found.bytes)
            copied++
          } catch (error) {
            errors.push({
              key,
              message: String((error as Error)?.message || error).slice(0, 160)
            })
          }
        }
      }
      await Promise.all(Array.from(
        { length: Math.min(3, entries.length) }, worker))
      return {
        enabled: true, copied, present, failed: errors.length,
        firstError: errors[0]?.message ?? null, errors
      }
    }
  }
}
