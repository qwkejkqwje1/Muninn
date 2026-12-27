import { linkPreview } from "./link-preview.js"
import { limitAuthFailures } from "./rate-limit.js"
import type { Access, Bytes, Env } from "./env.js"
import type { BlobStoreSet } from "./blobstore.js"
import { createBlobStore, webdavStore } from "./blobstore.js"
import {
  authenticateDevice, authenticateWidget, getWidgetFeed,
  issueDeviceToken, issueWidgetToken, putWidgetFeed,
  revokeDeviceTokens, revokeWidgetToken
} from "./access.js"
import {
  createAiGrant, createPublicSnapshot, deleteAiGrant,
  deletePublicSnapshot, listAiGrants, listPublicSnapshots,
  readAiPackage, readPublicSnapshot
} from "./external.js"

const MAX_BYTES = 24 * 1024 * 1024

const ROOT_SNAPSHOT = "ROOT"

const encoder = new TextEncoder()

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const BASE64_PATTERN =
  /^[A-Za-z0-9+/]+={0,2}$/

function json(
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

function failure(status: number, code: string, message: string): Response {
  return json({
    ok: false,
    code,
    message
  }, status)
}

async function digest(bytes: BufferSource): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes)
  )
}

async function sha256(bytes: Bytes): Promise<string> {
  bytes = bytes as Uint8Array
  const hash = await digest(bytes)

  return Array.from(hash)
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("")
}

async function authorized(request: Request, env: Env): Promise<boolean> {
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

function hasExactKeys(value: unknown, allowed: string[]): value is Record<string, unknown> {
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

function validBase64(value: unknown, maxLength: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.length % 4 === 0 &&
    BASE64_PATTERN.test(value)
  )
}

interface CryptoBox {
  iv: string
  cipher: string
}

function validBox(box: unknown, wrappedKey: boolean = false): box is CryptoBox {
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

interface Envelope {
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

function validEnvelope(value: unknown): value is Envelope {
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


// Хранилище шифротекста: primary (биндинг VAULT — Workers KV или R2)
// плюс необязательные bulk и mirror на S3/WebDAV (см. blobstore.js).
// Формат объектов и клиента от выбора не зависят.
function store(env: Env): BlobStoreSet {
  return createBlobStore(env)
}

async function vaultGet(
  env: Env, key: string, kind?: string,
  verify?: (bytes: Bytes) => Promise<boolean>
): Promise<Bytes | null> {
  const found = await store(env).get(key, kind, verify)
  return found.bytes
}

async function vaultPut(
  env: Env, key: string, bytes: Bytes, kind?: string
): Promise<{ mirrorOk: boolean; wrote: string; spilled: boolean }> {
  const result = await store(env).put(key, bytes, kind)
  await countUsage(env, result?.wrote || "other")
  return result
}

// Общий для всех устройств счётчик записей по хранилищам за сутки UTC.
async function countUsage(env: Env, name: string): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO usage_daily VALUES (?, ?, 1) " +
      "ON CONFLICT(day, store) DO UPDATE SET writes = writes + 1"
    ).bind(new Date().toISOString().slice(0, 10), name).run()
  } catch { /* счётчик не должен ломать запись */ }
}

async function getUsage(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT store, writes FROM usage_daily WHERE day = ?"
  ).bind(new Date().toISOString().slice(0, 10)).all()
  return json({ ok: true, usage: results ?? [] })
}

async function vaultDelete(env: Env, key: string): Promise<void> {
  await store(env).delete(key)
}

interface SnapshotRow {
  snapshot_id: string
  vault_id: string
  revision: number
  object_key: string
  encrypted_size: number
  content_sha256: string
  created_at: number
}

async function latestSnapshot(env: Env): Promise<SnapshotRow | null> {
  return env.DB.prepare(`
    SELECT
      snapshot_id,
      vault_id,
      revision,
      object_key,
      encrypted_size,
      content_sha256,
      created_at
    FROM cloud_snapshots
    ORDER BY sequence DESC
    LIMIT 1
  `).first<SnapshotRow>()
}

async function getVault(env: Env): Promise<Response> {
  const current = await latestSnapshot(env)

  if (!current) {
    return json({
      ok: true,
      exists: false,
      snapshotId: null,
      envelope: null
    })
  }

  const bytes = await vaultGet(env, current.object_key)

  if (!bytes) {
    return failure(
      503,
      "OBJECT_MISSING",
      "Объект хранилища недоступен."
    )
  }

  const checksum = await sha256(bytes)

  if (checksum !== current.content_sha256) {
    return failure(
      503,
      "INTEGRITY_ERROR",
      "Ошибка проверки целостности."
    )
  }

  const envelope: unknown = JSON.parse(
    new TextDecoder().decode(bytes as Uint8Array)
  )

  if (!validEnvelope(envelope)) {
    return failure(
      503,
      "INVALID_OBJECT",
      "Некорректный формат объекта."
    )
  }

  return json({
    ok: true,
    exists: true,
    snapshotId: current.snapshot_id,
    savedAt: current.created_at,
    envelope
  })
}

async function getHead(env: Env): Promise<Response> {
  const current = await latestSnapshot(env)

  return json({
    ok: true,
    exists: Boolean(current),

    snapshotId:
      current?.snapshot_id ?? null,

    revision:
      current?.revision ?? null,

    savedAt:
      current?.created_at ?? null
  })
}

async function readLimitedBody(request: Request): Promise<Uint8Array> {
  const length = Number(
    request.headers.get("Content-Length")
  )

  if (length && length > MAX_BYTES) {
    throw new RangeError("TOO_LARGE")
  }

  if (!request.body) {
    throw new Error("EMPTY_BODY")
  }

  const reader = request.body.getReader()

  const chunks: Uint8Array[] = []

  let size = 0

  try {
    while (true) {
      const { value, done } = await reader.read()

      if (done) break

      size += value.byteLength

      if (size > MAX_BYTES) {
        await reader.cancel()
        throw new RangeError("TOO_LARGE")
      }

      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const result = new Uint8Array(size)

  let position = 0

  for (const chunk of chunks) {
    result.set(chunk, position)
    position += chunk.length
  }

  return result
}

async function saveVault(request: Request, env: Env): Promise<Response> {
  const contentType =
    request.headers.get("Content-Type") || ""

  if (!contentType.includes("application/json")) {
    return failure(
      415,
      "INVALID_CONTENT_TYPE",
      "Ожидался JSON."
    )
  }

  const parent = request.headers.get(
    "X-Muninn-Parent"
  )

  if (
    !parent ||
    (parent !== ROOT_SNAPSHOT &&
      !UUID_PATTERN.test(parent))
  ) {
    return failure(
      400,
      "INVALID_PARENT",
      "Не указана предыдущая версия."
    )
  }

  let bytes: Uint8Array
  let envelope: unknown

  try {
    bytes = await readLimitedBody(request)

    envelope = JSON.parse(
      new TextDecoder("utf-8", {
        fatal: true
      }).decode(bytes)
    )
  } catch (error) {
    if (error instanceof RangeError) {
      return failure(
        413,
        "TOO_LARGE",
        "Превышен размер облачного снимка."
      )
    }

    return failure(
      400,
      "INVALID_JSON",
      "Некорректные данные."
    )
  }

  if (!validEnvelope(envelope)) {
    return failure(
      400,
      "INVALID_ENVELOPE",
      "Данные не соответствуют формату Muninn."
    )
  }

  const current = await latestSnapshot(env)

  const currentId =
    current?.snapshot_id ?? ROOT_SNAPSHOT

  if (parent !== currentId) {
    return failure(
      409,
      "REVISION_CONFLICT",
      "Хранилище изменено на другом устройстве."
    )
  }

  if (current) {
    if (current.vault_id !== envelope.vaultId) {
      return failure(
        409,
        "VAULT_MISMATCH",
        "Это другое хранилище."
      )
    }

    if (envelope.revision !== current.revision + 1) {
      return failure(
        409,
        "INVALID_REVISION",
        "Неверная ревизия."
      )
    }
  }

  const snapshotId = crypto.randomUUID()

  const storedBytes = encoder.encode(
    JSON.stringify(envelope)
  )

  const checksum = await sha256(storedBytes)

  const objectKey =
    `vaults/${envelope.vaultId}/` +
    `snapshots/${snapshotId}.json`

  const now = Date.now()

  await vaultPut(env, objectKey, storedBytes)

  let result: D1Result

  try {
    result = await env.DB.prepare(`
      INSERT INTO cloud_snapshots (
        snapshot_id,
        parent_id,
        vault_id,
        revision,
        object_key,
        encrypted_size,
        content_sha256,
        created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE COALESCE(
        (
          SELECT snapshot_id
          FROM cloud_snapshots
          ORDER BY sequence DESC
          LIMIT 1
        ),
        'ROOT'
      ) = ?
      ON CONFLICT(parent_id) DO NOTHING
    `).bind(
      snapshotId,
      parent,
      envelope.vaultId,
      envelope.revision,
      objectKey,
      storedBytes.byteLength,
      checksum,
      now,
      parent
    ).run()
  } catch {
    // Не удаляем объект при неопределённом результате
    // транзакции D1: запись могла успешно зафиксироваться.
    return failure(
      503,
      "COMMIT_UNCERTAIN",
      "Не удалось подтвердить сохранение. " +
      "Проверьте последнюю облачную версию."
    )
  }

  if (result.meta.changes !== 1) {
    // Этот объект не был опубликован в D1.
    await vaultDelete(env, objectKey).catch(() => {})

    return failure(
      409,
      "REVISION_CONFLICT",
      "Другое устройство уже сохранило изменения."
    )
  }

  await pruneHistory(env).catch(() => {})

  return json({
    ok: true,
    snapshotId,
    revision: envelope.revision,
    savedAt: now,
    encryptedSize: storedBytes.byteLength
  }, 201)
}


let storageStatsCache: { at: number; body: unknown } | null = null
async function getStorageStats(env: Env): Promise<Response> {
  // Статистика сканирует все объекты; без кэша частые вызовы
  // съедают бесплатный лимит чтений D1 (5 млн строк/сутки).
  if (storageStatsCache && Date.now() - storageStatsCache.at < 300000) {
    return json(storageStatsCache.body)
  }
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS object_count,
      COALESCE(SUM(encrypted_size),0) AS accounted_bytes,
      COALESCE((SELECT encrypted_size FROM cloud_snapshots
        ORDER BY sequence DESC LIMIT 1),0) AS active_bytes
    FROM cloud_snapshots`).first<{
      object_count: number; accounted_bytes: number; active_bytes: number
    }>()
  const v1Accounted = Number(row?.accounted_bytes ?? 0)
  const v1Active = Number(row?.active_bytes ?? 0)
  const v1Count = Number(row?.object_count ?? 0)

  const byKind = await env.DB.prepare(
    "SELECT kind, COUNT(*) AS c, COALESCE(SUM(encrypted_size),0) AS b " +
    "FROM cloud_objects GROUP BY kind"
  ).all<{ kind: string; c: number; b: number }>()
    .catch(() => ({ results: [] as { kind: string; c: number; b: number }[] }))

  let v2Bytes = 0
  let v2Count = 0
  let notesBytes = 0
  let notesCount = 0
  let attachmentsBytes = 0
  let attachmentsCount = 0

  for (const r of byKind?.results ?? []) {
    const c = Number(r.c ?? 0)
    const b = Number(r.b ?? 0)
    v2Count += c
    v2Bytes += b
    if (r.kind === "note") {
      notesCount += c
      notesBytes += b
    } else if (r.kind === "attachment") {
      attachmentsCount += c
      attachmentsBytes += b
    }
  }

  const budget = Number(env.MUNINN_STORAGE_BUDGET_BYTES)
  const body = { ok: true, stats: {
    provider: env.MUNINN_STORAGE_PROVIDER === "r2" ? "r2" : "kv",
    activeBytes: v1Active > 0 ? v1Active : notesBytes + attachmentsBytes,
    historyBytes: Math.max(0, v1Accounted - v1Active),
    accountedBytes: v1Accounted + v2Bytes,
    objectCount: v1Count + v2Count,
    notesBytes,
    notesCount,
    attachmentsBytes,
    attachmentsCount,
    appBudgetBytes: Number.isSafeInteger(budget) && budget > 0 ? budget : null,
    measuredAt: Date.now()
  }}
  storageStatsCache = { at: Date.now(), body }
  return json(body)
}

// История v1: текущий снимок + два предыдущих. Старые объекты
// удаляются только после подтверждённой записи нового снимка.
async function pruneHistory(env: Env, keep: number = 3): Promise<void> {
  const { results } = await env.DB.prepare(`
    SELECT snapshot_id, object_key FROM cloud_snapshots
    ORDER BY sequence DESC LIMIT -1 OFFSET ?`).bind(keep)
    .all<{ snapshot_id: string; object_key: string }>()
  for (const row of results ?? []) {
    await vaultDelete(env, row.object_key).catch(() => {})
    await env.DB.prepare(
      "DELETE FROM cloud_snapshots WHERE snapshot_id = ?"
    ).bind(row.snapshot_id).run().catch(() => {})
  }
}


const OBJECT_ID = /^[A-Za-z0-9-]{1,80}$/
const KINDS = ["header","manifest","note","attachment"]

async function getHead2(env: Env): Promise<Response> {
  const row = await env.DB.prepare(
    "SELECT manifest_id, generation, saved_at FROM cloud_head WHERE id = 1"
  ).first<{ manifest_id: string; generation: number; saved_at: number }>()
  return json({ ok: true, exists: Boolean(row),
    manifestId: row?.manifest_id ?? null,
    generation: row?.generation ?? null,
    savedAt: row?.saved_at ?? null })
}

// Cloudflare Edge Cache для неизменяемых зашифрованных объектов v2
// (note, manifest, attachment — но НЕ header): повторные чтения
// обслуживаются с ближайшего Edge-узла за ~10 мс вместо 300–600 мс
// WebDAV-запроса до Koofr. В кэш попадает только шифротекст, доступ
// к ручке всё равно закрыт проверкой токена в api().
function edgeCacheRequest(id: string, checksum: string): Request {
  return new Request(
    `https://muninn-edge-cache.internal/v2/objects/${encodeURIComponent(id)}/${encodeURIComponent(checksum)}`,
    { method: "GET" }
  )
}

async function edgeCacheGet(
  id: string, checksum: string
): Promise<ArrayBuffer | null> {
  try {
    if (typeof caches === "undefined" || !caches.default) return null
    const hit = await caches.default.match(edgeCacheRequest(id, checksum))
    return hit ? await hit.arrayBuffer() : null
  } catch {
    return null
  }
}

function edgeCachePut(
  ctx: ExecutionContext | null | undefined,
  id: string, checksum: string, bytes: Bytes
): void {
  try {
    if (typeof caches === "undefined" || !caches.default) return
    const resp = new Response((bytes as Uint8Array).slice(0) as BodyInit, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable"
      }
    })
    const promise = caches.default.put(edgeCacheRequest(id, checksum), resp)
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(promise.catch(() => {}))
    }
  } catch {
    // best-effort
  }
}

async function putObject(
  request: Request, env: Env, id: string,
  ctx?: ExecutionContext | null
): Promise<Response> {
  const kind = request.headers.get("X-Muninn-Kind") || ""
  if (!OBJECT_ID.test(id) || !KINDS.includes(kind))
    return failure(400, "INVALID_OBJECT", "Некорректный объект.")
  let bytes: Uint8Array
  try { bytes = await readLimitedBody(request) }
  catch { return failure(413, "TOO_LARGE", "Объект слишком большой.") }
  const checksum = await sha256(bytes)
  const dedup = request.headers.get("X-Muninn-Dedup") === "1"
  const existing = await env.DB.prepare(
    "SELECT content_sha256, kind, encrypted_size " +
    "FROM cloud_objects WHERE object_id = ?"
  ).bind(id).first<{
    content_sha256: string; kind: string; encrypted_size: number
  }>()
  // Запись в реестре есть, а объекта нет или он другого размера
  // (записан прежним клиентом): принимаем заново.
  let stale = false
  if (existing && kind !== "header") {
    if (dedup) {
      if (existing.kind !== kind) {
        return failure(409, "OBJECT_CONFLICT",
          "Объект уже существует с другим типом.")
      }
      let present: boolean
      try {
        present = await store(env).has("objects/" + id, kind)
      } catch {
        return failure(503, "STORAGE_READ_FAILED",
          "Хранилище не подтвердило наличие объекта.")
      }
      stale = !present ||
        Number(existing.encrypted_size) !== bytes.byteLength
    }
    if (dedup && !stale) {
      await env.DB.prepare(
        "UPDATE cloud_objects SET created_at = ? " +
        "WHERE object_id = ? AND created_at < ?"
      ).bind(Date.now(), id, Date.now() - 300000).run()
      // Keyed-CAS: objectId детерминированно выведен из HMAC(dedupKey, plaintext).
      // Повторная заливка того же контента с новым случайным IV идемпотентна —
      // не перезаписываем Koofr и не отдаём ложный 409.
      return json({
        ok: true,
        objectId: id,
        size: bytes.byteLength,
        deduplicated: true
      }, 200)
    }
    if (!stale && existing.content_sha256 !== checksum) {
      return failure(409, "OBJECT_CONFLICT", "Объект уже существует с другим содержимым.")
    }
  }
  if (!existing || stale || kind === "header") {
    try {
      await vaultPut(env, "objects/" + id, new Uint8Array(bytes), kind)
    } catch (error) {
      // Не глотаем причину: клиент покажет её пользователю вместо
      // голого 500 (например, дневной лимит записей KV).
      return failure(503, "STORAGE_WRITE_FAILED",
        "Хранилище отказало в записи: " +
        String((error as Error)?.message || error).slice(0, 160))
    }
    await env.DB.prepare(`INSERT INTO cloud_objects
      (object_id, kind, encrypted_size, content_sha256, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(object_id) DO UPDATE SET
        encrypted_size = excluded.encrypted_size,
        content_sha256 = excluded.content_sha256,
        created_at = excluded.created_at`)
      .bind(id, kind, bytes.byteLength, checksum, Date.now()).run()
    if (kind === "header") {
      // До миграции 0006 колонки нет: заголовок живёт только в KV.
      try {
        await env.DB.prepare("UPDATE cloud_head SET header = ? WHERE id = 1")
          .bind(new TextDecoder().decode(bytes)).run()
      } catch {}
    }
    if (kind !== "header") {
      edgeCachePut(ctx, id, checksum, bytes)
    }
  }
  return json({ ok: true, objectId: id, size: bytes.byteLength }, 201)
}

async function getObject(
  request: Request, env: Env, id: string,
  ctx?: ExecutionContext | null
): Promise<Response> {
  if (!OBJECT_ID.test(id))
    return failure(400, "INVALID_OBJECT", "Некорректный объект.")
  if (id === "header") {
    let head: { header: string | null } | null = null
    try {
      head = await env.DB.prepare(
        "SELECT header FROM cloud_head WHERE id = 1")
        .first<{ header: string | null }>()
    } catch {}
    if (head?.header) return new Response(head.header, {
      headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store" }
    })
  }
  const row = await env.DB.prepare(
    "SELECT kind, content_sha256 FROM cloud_objects WHERE object_id = ?"
  ).bind(id).first<{ kind: string; content_sha256: string }>()
  if (!row) return failure(404, "NOT_FOUND", "Объект не найден.")

  const immutable = row.kind !== "header"
  const etag = `"${row.content_sha256}"`
  if (immutable && request.headers.get("If-None-Match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "private, max-age=31536000, immutable"
      }
    })
  }

  let bytes: Bytes | null = null
  let cacheState = "BYPASS"
  if (immutable) {
    bytes = await edgeCacheGet(id, row.content_sha256)
    cacheState = bytes ? "HIT" : "MISS"
  }

  if (!bytes) {
    const found = await store(env).get(
      "objects/" + id, row.kind,
      async candidate => await sha256(candidate) === row.content_sha256)
    if (!found.bytes) {
      return found.failedIntegrity
        ? failure(503, "INTEGRITY_ERROR", "Ошибка проверки целостности.")
        : failure(503, "OBJECT_MISSING", "Объект недоступен.")
    }
    bytes = found.bytes
    if (immutable) {
      edgeCachePut(ctx, id, row.content_sha256, bytes)
    }
  }

  return new Response(bytes as BodyInit, { headers: {
    "Content-Type": "application/octet-stream",
    "Cache-Control": immutable
      ? "private, max-age=31536000, immutable"
      : "no-store, private",
    ...(immutable ? { ETag: etag, "X-Muninn-Cache": cacheState } : {}),
    "X-Content-Type-Options": "nosniff"
  }})
}

// Обращения к KV/S3/WebDAV за один вызов /exists. Бесплатный воркер
// даёт 50 подзапросов; на 500 id уже уходит около 22 на D1.
const EXISTS_PROBE_BUDGET = 20

async function checkObjectsExist(request: Request, env: Env): Promise<Response> {
  let body: { ids?: unknown } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }
  const rawIds = Array.isArray(body?.ids) ? body.ids : null
  if (!rawIds || rawIds.length > 500) {
    return failure(400, "INVALID_IDS", "Ожидается массив ids (до 500 элементов).")
  }
  const valid = [...new Set(
    rawIds.filter((id): id is string =>
      typeof id === "string" && OBJECT_ID.test(id))
  )]
  if (!valid.length) return json({ present: [] })

  // D1 ограничивает число bind-параметров на один запрос (~100),
  // поэтому проверяем чанками по 80 ID за один round-trip.
  const registered: { key: string; kind: string }[] = []
  const CHUNK = 80
  for (let i = 0; i < valid.length; i += CHUNK) {
    const slice = valid.slice(i, i + CHUNK)
    const placeholders = slice.map(() => "?").join(",")
    const { results } = await env.DB.prepare(
      `SELECT object_id, kind FROM cloud_objects WHERE object_id IN (${placeholders})`
    ).bind(...slice).all<{ object_id: string; kind: string }>()
    await env.DB.prepare(
      `UPDATE cloud_objects SET created_at = ? WHERE object_id IN (${placeholders}) AND created_at < ?`
    ).bind(Date.now(), ...slice, Date.now() - 300000).run()
    for (const row of results ?? []) {
      if (row?.object_id) {
        registered.push({ key: "objects/" + row.object_id, kind: row.kind })
      }
    }
  }
  // Строка реестра ещё не значит, что объект на месте. Строку без
  // объекта не удаляем: при неверной настройке хранилища (чужой
  // префикс, отвечающий 404) это стёрло бы реестр. Клиент получает
  // «нет», а PUT с dedup перезаписывает объект и чинит строку.
  const found = await store(env).locate(registered, EXISTS_PROBE_BUDGET)
  const idOf = (key: string): string => key.slice("objects/".length)
  return json({
    present: [...found.present].map(idOf),
    remaining: found.deferred.map(idOf)
  })
}

async function testBackendConnection(env: Env): Promise<Response> {
  if (!env.WEBDAV_URL || !env.WEBDAV_USER || !env.WEBDAV_PASSWORD) {
    return json({
      ok: false,
      provider: "webdav",
      latencyMs: 0,
      status: 0,
      message: "Секреты WEBDAV_URL, WEBDAV_USER или WEBDAV_PASSWORD не заданы в Cloudflare."
    })
  }
  try {
    const result = await webdavStore(env).probe!()
    return json(result)
  } catch (err) {
    return json({
      ok: false,
      provider: String(env.WEBDAV_URL).includes("app.koofr.net") ? "koofr" : "webdav",
      latencyMs: 0,
      status: 0,
      message: "Ошибка соединения WebDAV: " + String((err as Error)?.message || err).slice(0, 180)
    })
  }
}

// Старые манифесты быстро заполнили бы 500 МБ D1: оставляем
// несколько последних. По 3 за раз из-за лимита подзапросов.
async function pruneManifests(env: Env, currentId: string): Promise<void> {
  if (env.NOTES_DB !== "d1") return
  try {
    const { results } = await env.DB.prepare(
      "SELECT object_id FROM cloud_objects WHERE kind = 'manifest' " +
      "AND object_id != ? AND created_at < ? " +
      "ORDER BY created_at DESC LIMIT 3 OFFSET 5"
    ).bind(currentId, Date.now() - 600000).all<{ object_id: string }>()
    for (const { object_id } of results ?? []) {
      await vaultDelete(env, "objects/" + object_id)
      await env.DB.prepare("DELETE FROM cloud_objects WHERE object_id = ?")
        .bind(object_id).run()
    }
  } catch { /* уборка не должна ломать сохранение */ }
}

// Signal (опционально): отдельный воркер muninn-signal с Durable
// Object SignalRoom, доступ только через binding SIGNAL из Pages.
// Нет binding — endpoint билета 501, клиент остаётся на polling,
// публикация никого не уведомляет и не ломается. Binding может быть
// durable_objects с script_name (env.SIGNAL — namespace DO) или
// service binding (env.SIGNAL.fetch, помечаем запросы внутренним
// заголовком — прямой fetch signal-воркера без него получает 404).
function signalFetch(
  env: Env, path: string, init: RequestInit = {}
): Promise<Response> | null {
  const binding = env.SIGNAL as
    (Partial<DurableObjectNamespace> & Partial<Fetcher>) | undefined
  if (!binding) return null
  if (typeof binding.idFromName === "function" &&
      typeof binding.get === "function") {
    const stub = (binding as DurableObjectNamespace)
      .get((binding as DurableObjectNamespace).idFromName("muninn"))
    return stub.fetch("https://muninn-signal.internal" + path, init)
  }
  if (typeof binding.fetch === "function") {
    const headers = new Headers(init.headers)
    headers.set("X-Muninn-Signal", "1")
    return (binding as Fetcher).fetch(
      "https://muninn-signal.internal" + path, { ...init, headers })
  }
  return null
}

// Уведомление о новой generation после publish head. Best-effort:
// сигнал не должен задерживать или ломать публикацию. Без ctx
// (тесты) — просто запускаем и не ждём.
function notifySignal(
  env: Env, ctx: ExecutionContext | null | undefined, generation: number
): void {
  let pending: Promise<Response> | null
  try {
    pending = signalFetch(env, "/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation })
    })
  } catch {
    return
  }
  if (!pending) return
  const guarded = Promise.resolve(pending).catch(() => {})
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(guarded)
  }
}

// Одноразовый билет для WebSocket: выдаётся только авторизованным
// POST с полным доступом (область проверяет api()).
async function signalTicket(env: Env): Promise<Response> {
  const pending = signalFetch(env, "/ticket", { method: "POST" })
  if (!pending) {
    return failure(
      501, "SIGNAL_UNAVAILABLE",
      "Мгновенные уведомления не подключены.")
  }
  let response: Response
  try {
    response = await pending
  } catch {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер недоступен.")
  }
  let data: { ticket?: unknown; expiresAt?: unknown } | null = null
  try { data = await response.json() } catch { /* ниже 502 */ }
  if (!response.ok || typeof data?.ticket !== "string" || !data.ticket) {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер не выдал билет.")
  }
  return json({
    ok: true,
    ticket: data.ticket,
    expiresAt: typeof data.expiresAt === "number"
      ? data.expiresAt
      : Date.now() + 30000
  })
}

// Сокет: заголовком не авторизуется, доступ даёт одноразовый билет
// в URL (выдан авторизованным POST, живёт ~30 с, сгорает в DO).
// Поэтому маршрут идёт мимо проверки Authorization в api(), но с
// теми же проверками origin.
async function signalSocket(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get("Origin")
  if (origin && origin !== url.origin) {
    return failure(403, "ORIGIN_DENIED", "Запрос отклонён.")
  }
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return failure(403, "CROSS_SITE_DENIED", "Запрос отклонён.")
  }
  const ticket = url.searchParams.get("ticket") || ""
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(ticket)) {
    return failure(400, "TICKET_INVALID", "Некорректный билет.")
  }
  const pending = signalFetch(
    env, "/ws?ticket=" + encodeURIComponent(ticket),
    { method: "GET", headers: request.headers })
  if (!pending) {
    return failure(
      501, "SIGNAL_UNAVAILABLE",
      "Мгновенные уведомления не подключены.")
  }
  try {
    return await pending
  } catch {
    return failure(
      502, "SIGNAL_ERROR", "Signal-воркер недоступен.")
  }
}

async function publishHead(
  request: Request, env: Env, rekey: boolean = false,
  ctx: ExecutionContext | null = null
): Promise<Response> {
  let body: {
    expectedManifestId?: unknown; manifestId?: unknown
    generation?: unknown; header?: unknown; revokeAccess?: unknown
  } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }
  const { expectedManifestId, manifestId, generation, header,
    revokeAccess } =
    (body ?? {}) as {
      expectedManifestId?: string | null; manifestId?: string
      generation?: number; header?: string; revokeAccess?: boolean
    }
  if (rekey && (typeof header !== "string" || !header || header.length > 16384 ||
      !expectedManifestId))
    return failure(400, "INVALID_PUBLISH", "Некорректная смена ключа.")
  if (!OBJECT_ID.test(manifestId || "") ||
      !(expectedManifestId === null || OBJECT_ID.test(expectedManifestId || "")) ||
      !Number.isSafeInteger(generation) || (generation as number) < 1)
    return failure(400, "INVALID_PUBLISH", "Некорректная публикация.")
  const manifest = await env.DB.prepare(
    "SELECT object_id FROM cloud_objects WHERE object_id = ? AND kind = 'manifest'"
  ).bind(manifestId).first()
  if (!manifest) return failure(400, "MANIFEST_MISSING", "Манифест не загружен.")
  const now = Date.now()
  let result: D1Result
  if (rekey) {
    result = await env.DB.prepare(`UPDATE cloud_head
      SET manifest_id = ?, generation = ?, saved_at = ?, header = ?
      WHERE id = 1 AND manifest_id = ?`)
      .bind(manifestId, generation, now, header, expectedManifestId).run()
  } else if (expectedManifestId === null) {
    result = await env.DB.prepare(`INSERT INTO cloud_head
      (id, manifest_id, generation, saved_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`).bind(manifestId, generation, now).run()
  } else {
    result = await env.DB.prepare(`UPDATE cloud_head
      SET manifest_id = ?, generation = ?, saved_at = ?
      WHERE id = 1 AND manifest_id = ?`)
      .bind(manifestId, generation, now, expectedManifestId).run()
  }
  if (result.meta.changes !== 1)
    return failure(409, "REVISION_CONFLICT", "Хранилище изменено на другом устройстве.")
  if (rekey && revokeAccess === true) {
    // Ротация из-за подозрения на взлом: старые токены устройств
    // и виджета умирают вместе со старым ключом. Главный ключ
    // сервера не трогаем — им владелец войдёт и перевыпустит.
    await env.DB.prepare("DELETE FROM device_tokens").run()
      .catch(() => {})
    await revokeWidgetToken(env).catch(() => {})
  }
  if (!rekey) await pruneManifests(env, manifestId!)
  notifySignal(env, ctx, generation!)
  return json({ ok: true, manifestId, generation, savedAt: now })
}

async function listObjects(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(`
    SELECT object_id, kind, encrypted_size, created_at
    FROM cloud_objects
    ORDER BY created_at, object_id`)
    .all<{
      object_id: string; kind: string
      encrypted_size: number; created_at: number
    }>()
  const objects = (results ?? []).map(row => ({
    id: row.object_id,
    kind: row.kind,
    size: Number(row.encrypted_size),
    created: Number(row.created_at)
  }))
  return json({
    ok: true,
    objects,
    totalBytes: objects.reduce((sum, object) => sum + object.size, 0)
  })
}

// Ручная сборка мусора: клиент присылает id осиротевших объектов и
// generation манифеста, от которого считал. Header и текущий
// манифест не удаляются никогда, отсутствующие id пропускаются,
// повторный запрос идемпотентен.
async function cleanupObjects(request: Request, env: Env): Promise<Response> {
  let body: { deleteIds?: unknown; generation?: unknown } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }

  const { deleteIds, generation } = (body ?? {}) as {
    deleteIds?: string[]; generation?: number
  }
  // Пачка маленькая намеренно: бесплатный Workers/Pages даёт
  // 50 подзапросов на вызов, а один объект — это DELETE в KV,
  // DELETE в Koofr и доля запросов реестра/D1. Пачка из 500
  // гарантированно пробивала лимит и падала в 500 SERVER_ERROR
  // (журнал Amy 23.12: cleanup 500 три раза), мусор не удалялся.
  // Клиент шлёт по 10 и показывает прогресс; повторный запуск
  // идемпотентно добирает остаток.
  if (
    !Array.isArray(deleteIds) ||
    deleteIds.length > 20 ||
    !deleteIds.every(id => id === "header" || UUID_PATTERN.test(id)) ||
    (generation !== undefined &&
      (!Number.isSafeInteger(generation) || generation < 1))
  ) {
    return failure(400, "INVALID_CLEANUP", "Некорректный список объектов.")
  }

  const head = await env.DB.prepare(
    "SELECT manifest_id, generation FROM cloud_head WHERE id = 1"
  ).first<{ manifest_id: string; generation: number }>()

  if (generation !== undefined && generation !== head?.generation) {
    return failure(
      409,
      "REVISION_CONFLICT",
      "Хранилище изменено на другом устройстве. Сборка мусора отменена."
    )
  }

  // Свежие объекты не трогаем: параллельное сохранение могло уже
  // загрузить объект новой версии заметки, но ещё не опубликовать
  // манифест, который на него ссылается. Для клиента он выглядит
  // осиротевшим, а удаление сломало бы только что сохранённое.
  const cutoff = Date.now() - 10 * 60 * 1000
  const ids = [...new Set(deleteIds)]
    .filter(id => id !== "header" && id !== head?.manifest_id)
  if (!ids.length) {
    return json({
      ok: true, deleted: 0, skipped: deleteIds.length,
      failed: 0, freedBytes: 0
    })
  }

  // Забираем строки реестра одним условным DELETE: generation в
  // условии — защита от параллельной публикации, RETURNING даёт
  // метаданные для отката, если физическое удаление не пройдёт.
  const placeholders = ids.map(() => "?").join(",")
  const claimSql =
    "DELETE FROM cloud_objects WHERE object_id IN (" + placeholders + ") " +
    "AND created_at < ?" +
    (generation === undefined ? "" :
      " AND EXISTS (SELECT 1 FROM cloud_head " +
      "WHERE id = 1 AND generation = ?)") +
    " RETURNING object_id, kind, encrypted_size, content_sha256, created_at"
  const claimArgs = generation === undefined
    ? [...ids, cutoff]
    : [...ids, cutoff, generation]
  const { results: claimed } = await env.DB.prepare(claimSql)
    .bind(...claimArgs).all<{
      object_id: string; kind: string; encrypted_size: number
      content_sha256: string; created_at: number
    }>()
  const rows = claimed ?? []

  if (!rows.length && generation !== undefined) {
    const current = await env.DB.prepare(
      "SELECT generation FROM cloud_head WHERE id = 1"
    ).first<{ generation: number }>()
    if (current?.generation !== generation) {
      return failure(
        409,
        "REVISION_CONFLICT",
        "Хранилище изменено на другом устройстве. " +
        "Сборка мусора остановлена."
      )
    }
  }

  // Физическое удаление одним экземпляром blobstore на всю пачку:
  // раньше vaultDelete создавал хранилище на каждый объект и
  // d1Store каждый раз гонял CREATE TABLE — лишний подзапрос.
  const blob = store(env)
  const failedRows: typeof rows = []
  let deleted = 0
  let freedBytes = 0
  let next = 0
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next++]
      const result = await blob.deleteDetailed("objects/" + row.object_id)
      if (result.ok) {
        deleted++
        freedBytes += Number(row.encrypted_size)
      } else {
        failedRows.push(row)
      }
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(5, rows.length) }, worker))

  // Физически не удалилось — возвращаем строку реестра, чтобы
  // следующая сборка мусора повторила попытку, а не потеряла
  // сироту в Koofr/KV навсегда.
  for (const row of failedRows) {
    await env.DB.prepare(
      "INSERT INTO cloud_objects " +
      "(object_id, kind, encrypted_size, content_sha256, created_at) " +
      "VALUES (?, ?, ?, ?, ?) ON CONFLICT(object_id) DO NOTHING"
    ).bind(
      row.object_id, row.kind, row.encrypted_size,
      row.content_sha256, row.created_at
    ).run().catch(() => {})
  }

  if (deleted > 0) storageStatsCache = null

  return json({
    ok: true,
    deleted,
    skipped: deleteIds.length - deleted - failedRows.length,
    failed: failedRows.length,
    freedBytes
  })
}

// Устройства (0.3.0, Huginn): только реестр имён и last_seen.
// Доступ по-прежнему даёт общий серверный ключ; удаление записи
// доступ не отзывает, о чём честно сказано в интерфейсе.
async function registerDevice(request: Request, env: Env): Promise<Response> {
  let body: { id?: unknown; name?: unknown } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }

  const { id, name } = (body ?? {}) as { id?: string; name?: string }
  if (
    !UUID_PATTERN.test(id || "") ||
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 80
  ) {
    return failure(400, "INVALID_DEVICE", "Проверьте имя и ID устройства.")
  }

  const now = Date.now()
  await env.DB.prepare(
    "INSERT INTO devices (id, name, created, last_seen) " +
    "VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET " +
    "name = excluded.name, last_seen = excluded.last_seen"
  ).bind(id, name.trim(), now, now).run()

  return json({ ok: true })
}

async function listDevices(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT id, name, created, last_seen, " +
    "(SELECT GROUP_CONCAT(scope) FROM device_tokens t " +
    "WHERE t.device_id = devices.id) AS scopes FROM devices " +
    "ORDER BY last_seen DESC"
  ).all<{
    id: string; name: string; created: number
    last_seen: number; scopes: string | null
  }>()

  return json({
    ok: true,
    devices: (results ?? []).map(row => {
      const scopes = [...new Set((row.scopes ?? "").split(",").filter(Boolean))]
        .sort()
      return {
        id: row.id,
        name: row.name,
        created: Number(row.created),
        lastSeen: Number(row.last_seen),
        // access — для старых клиентов; scopes — все области токенов.
        access: scopes.includes("full") ? "full" : scopes[0] ?? null,
        scopes
      }
    })
  })
}

async function deleteDevice(env: Env, id: string): Promise<Response> {
  if (!UUID_PATTERN.test(id || ""))
    return failure(400, "INVALID_DEVICE", "Некорректный ID устройства.")

  // Сначала токены: устройство теряет доступ немедленно.
  await revokeDeviceTokens(env, id)
  await env.DB.prepare(
    "DELETE FROM devices WHERE id = ?"
  ).bind(id).run()

  return json({ ok: true })
}

// Выдача токена доверенному устройству или расширению. Вызывается
// только с полным доступом: токен нельзя получить из другого токена
// ограниченной области.
async function trustDevice(request: Request, env: Env): Promise<Response> {
  let body: { id?: unknown; name?: unknown; scope?: unknown } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }
  const { id, name, scope = "full" } = (body ?? {}) as {
    id?: string; name?: string; scope?: "full" | "inbox"
  }
  if (
    !UUID_PATTERN.test(id || "") ||
    typeof name !== "string" || !name.trim() || name.trim().length > 80 ||
    !["full", "inbox"].includes(scope)
  ) {
    return failure(400, "INVALID_DEVICE", "Проверьте имя, ID и область доступа.")
  }
  const issued = await issueDeviceToken(
    env, { deviceId: id!, name: name.trim(), scope })
  return json({ ok: true, token: issued.token, expiresAt: issued.expiresAt })
}

// Состояние хранилищ: что подключено (без доступов и адресов).
function backendsInfo(env: Env): Response {
  try {
    return json({ ok: true, backends: createBlobStore(env).describe() })
  } catch (error) {
    return failure(500, "BACKEND_CONFIG", String((error as Error).message || error))
  }
}

// Зеркало (0.6.65). Воркер не сравнивает сам: отдаёт страницу
// реестра и список файлов зеркала, сравнивает клиент.
const MIRROR_REGISTRY_PAGE = 1000
// Бесплатный воркер даёт 50 подзапросов. Один объект в худшем обычном
// случае — HEAD, чтение из двух-трёх мест, MKCOL и два PUT.
const MIRROR_COPY_BATCH = 6

async function mirrorRegistry(url: URL, env: Env): Promise<Response> {
  const after = url.searchParams.get("after") || ""
  if (after && !OBJECT_ID.test(after)) {
    return failure(400, "INVALID_CURSOR", "Некорректный курсор.")
  }
  // Курсор по первичному ключу: без COUNT(*) и OFFSET.
  const { results } = await env.DB.prepare(
    "SELECT object_id, kind, encrypted_size FROM cloud_objects " +
    "WHERE object_id > ? ORDER BY object_id LIMIT ?"
  ).bind(after, MIRROR_REGISTRY_PAGE)
    .all<{ object_id: string; kind: string; encrypted_size: number }>()
  const rows = results ?? []
  return json({
    ok: true,
    rows: rows.map(row => ({
      id: row.object_id, kind: row.kind, size: Number(row.encrypted_size)
    })),
    next: rows.length === MIRROR_REGISTRY_PAGE
      ? rows[rows.length - 1].object_id : null
  })
}

async function mirrorList(url: URL, env: Env): Promise<Response> {
  let listed
  try {
    listed = await store(env).listMirror(url.searchParams.get("token"))
  } catch (error) {
    return failure(502, "MIRROR_LIST_FAILED",
      "Зеркало не отдало список: " +
      String((error as Error)?.message || error).slice(0, 160))
  }
  if (!listed) {
    return failure(404, "MIRROR_DISABLED", "Зеркало не подключено.")
  }
  return new Response(listed.response.body, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Muninn-List": listed.provider
    }
  })
}

// Копирует до MIRROR_COPY_BATCH названных объектов; каждый перед
// записью проверяется по SHA-256 из D1.
async function syncMirror(request: Request, env: Env): Promise<Response> {
  const body: { items?: unknown } | null =
    await request.json().catch(() => null)
  const items = Array.isArray(body?.items)
    ? body.items as { id?: unknown; replace?: unknown }[] : null
  if (!items || !items.length || items.length > MIRROR_COPY_BATCH ||
      !items.every(item =>
        typeof item?.id === "string" && OBJECT_ID.test(item.id))) {
    return failure(400, "INVALID_MIRROR_BATCH",
      "Ожидается от 1 до " + MIRROR_COPY_BATCH + " объектов.")
  }
  const replace = new Map(
    items.map(item => [item.id as string, item.replace === true]))
  const ids = [...replace.keys()]
  const { results } = await env.DB.prepare(
    "SELECT object_id, kind, content_sha256 FROM cloud_objects " +
    "WHERE object_id IN (" + ids.map(() => "?").join(",") + ")"
  ).bind(...ids)
    .all<{ object_id: string; kind: string; content_sha256: string }>()
  let rows = results ?? []

  const blobs = store(env)
  let headerCopied = 0
  const headerErrors: { key: string; message: string }[] = []
  // Действующий заголовок после смены пароля лежит в cloud_head, а не в
  // реестре: переписываем его в зеркало при каждом догоне.
  if (rows.some(row => row.object_id === "header")) {
    const head = await env.DB.prepare(
      "SELECT header FROM cloud_head WHERE id = 1"
    ).first<{ header: string | null }>().catch(() => null)
    if (head?.header) {
      rows = rows.filter(row => row.object_id !== "header")
      try {
        if (await blobs.putMirror(
          "objects/header", new TextEncoder().encode(head.header))) {
          headerCopied = 1
        }
      } catch (error) {
        headerErrors.push({
          key: "objects/header",
          message: String((error as Error)?.message || error).slice(0, 160)
        })
      }
    }
  }

  const result = await blobs.syncMirror(
    rows.map(row => ({
      key: "objects/" + row.object_id,
      kind: row.kind,
      sha: row.content_sha256,
      replace: replace.get(row.object_id)
    })),
    sha => async (bytes: Bytes) => await sha256(bytes) === sha)

  const errors = [...headerErrors, ...result.errors]
  return json({
    ok: true,
    enabled: result.enabled,
    copied: result.copied + headerCopied,
    present: result.present,
    failed: errors.length,
    errors: errors.map(error => ({
      id: error.key.slice("objects/".length), message: error.message
    }))
  })
}

// Внешний API быстрого добавления (scope "inbox" или "full").
// Записи лежат в очереди D1 только до открытия Muninn: приложение
// шифрует их локально (AES-256-GCM) в основное хранилище и удаляет
// из очереди через POST /api/v1/inbox/ack.
const INBOX_MAX_ITEMS = 200
// Лимиты в байтах UTF-8. Команда виджета может нести сжатую
// картинку, поэтому её предел выше предела вырезки.
const INBOX_MAX_SEALED_BYTES = 64_000
const INBOX_MAX_WIDGET_BYTES = 900_000
const INBOX_MAX_REQUEST_BYTES = 1_000_000
// D1 принимает не больше 100 параметров в запросе.
const INBOX_ACK_CHUNK = 100

// Открытый текст в D1 не принимается: только два зашифрованных
// конверта. Проверяется весь формат, а не один префикс.
const B64 = "[A-Za-z0-9+/]+={0,2}"
const SEALED_BODY = new RegExp(`^MUNINN-SEALED-V1:${B64}:${B64}:${B64}$`)
const WIDGET_BODY = new RegExp(`^MUNINN-WIDGET-V1:${B64}$`)

async function addInboxItem(
  request: Request, env: Env, access: Access
): Promise<Response> {
  let payload: Record<string, unknown>
  try {
    const raw = await request.text()
    if (new TextEncoder().encode(raw).byteLength > INBOX_MAX_REQUEST_BYTES) {
      return failure(413, "TOO_LARGE", "Запрос слишком большой.")
    }
    payload = JSON.parse(raw)
  } catch {
    return failure(400, "INVALID_JSON", "Ожидался JSON.")
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return failure(400, "INVALID_JSON", "Ожидался JSON-объект.")
  }

  const mode = ["note", "task", "checklist"].includes(payload.mode as string)
    ? payload.mode as string
    : "note"
  const rawText = typeof payload.text === "string" ? payload.text : ""
  const title = typeof payload.title === "string" ? payload.title.trim().slice(0, 300) : ""
  const body = (typeof payload.body === "string" ? payload.body : rawText).trim()
  const folder = typeof payload.folder === "string" ? payload.folder.trim().slice(0, 100) : ""
  const tags = Array.isArray(payload.tags)
    ? payload.tags
        .filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
        .map(t => t.trim().replace(/^#/, "").slice(0, 60))
        .slice(0, 30)
    : []

  if (!body) {
    return failure(400, "EMPTY_ITEM", "Укажите body с зашифрованным сообщением.")
  }
  const widget = body.startsWith("MUNINN-WIDGET-V1:")
  if (access.scope === "widget" && !widget) {
    return failure(403, "SCOPE_DENIED", "Виджет отправляет только свои команды.")
  }
  const limit = widget ? INBOX_MAX_WIDGET_BYTES : INBOX_MAX_SEALED_BYTES
  if (new TextEncoder().encode(body).byteLength > limit) {
    return failure(413, "TOO_LARGE",
      "Сообщение превышает лимит " + limit / 1000 + " КБ.")
  }
  // title, folder и tags легли бы в D1 открытым текстом: они
  // передаются только внутри конверта.
  if (!(widget ? WIDGET_BODY : SEALED_BODY).test(body) ||
      title || folder || tags.length) {
    return failure(400, "PLAINTEXT_REJECTED",
      "Сервер принимает только зашифрованные сообщения (MUNINN-SEALED-V1). " +
      "Заголовок, папка и теги передаются внутри конверта.")
  }

  const id = crypto.randomUUID()
  const now = Date.now()

  // Проверка лимита и вставка — один SQL: параллельные запросы
  // не могут обойти предел.
  const inserted = await env.DB.prepare(
    "INSERT INTO inbox_items (id, device_id, kind, title, body, folder, tags, created_at) " +
    "SELECT ?, ?, ?, '', ?, '', '[]', ? " +
    "WHERE (SELECT COUNT(*) FROM inbox_items) < ?"
  ).bind(
    id,
    access.deviceId ?? null,
    mode,
    body,
    now,
    INBOX_MAX_ITEMS
  ).run()
  if (!Number(inserted?.meta?.changes ?? 0)) {
    return failure(
      429,
      "INBOX_FULL",
      "Очередь входящих заполнена (200). Откройте Muninn для синхронизации."
    )
  }

  return json({ ok: true, id, mode, createdAt: now }, 201)
}

async function listInboxItems(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    "SELECT id, device_id, kind, title, body, folder, tags, created_at " +
    "FROM inbox_items ORDER BY created_at ASC LIMIT 200"
  ).all<{
    id: string; device_id: string | null; kind: string; title: string
    body: string; folder: string; tags: string; created_at: number
  }>()

  return json({
    ok: true,
    items: (results ?? []).map(row => {
      let parsedTags: string[] = []
      try {
        const raw = JSON.parse(row.tags || "[]")
        if (Array.isArray(raw)) parsedTags = raw.filter(
          (t): t is string => typeof t === "string")
      } catch {
        parsedTags = []
      }
      return {
        id: row.id,
        deviceId: row.device_id ?? null,
        mode: ["note", "task", "checklist"].includes(row.kind) ? row.kind : "note",
        title: String(row.title ?? ""),
        body: String(row.body ?? ""),
        folder: String(row.folder ?? ""),
        tags: parsedTags,
        createdAt: Number(row.created_at)
      }
    })
  })
}

async function ackInboxItems(request: Request, env: Env): Promise<Response> {
  let payload: { ids?: unknown } | null
  try {
    payload = await request.json()
  } catch {
    return failure(400, "INVALID_JSON", "Ожидался JSON.")
  }

  const ids = Array.isArray(payload?.ids)
    ? payload.ids.filter((id): id is string =>
        typeof id === "string" && UUID_PATTERN.test(id))
    : []

  if (!ids.length) {
    return json({ ok: true, deleted: 0 })
  }

  let deleted = 0
  const batch = ids.slice(0, INBOX_MAX_ITEMS)
  for (let i = 0; i < batch.length; i += INBOX_ACK_CHUNK) {
    const chunk = batch.slice(i, i + INBOX_ACK_CHUNK)
    const res = await env.DB.prepare(
      "DELETE FROM inbox_items WHERE id IN (" +
      chunk.map(() => "?").join(",") + ")"
    ).bind(...chunk).run()
    deleted += Number(res?.meta?.changes ?? 0)
  }

  return json({ ok: true, deleted })
}

// Виджет задач Pogodel (0.6.43). Токен выпускает/отзывает и фид
// публикует только полный доступ; читает фид только токен
// виджета. Сервер хранит один актуальный шифротекст фида.
const WIDGET_FEED_MAX_PAYLOAD = 512 * 1024

async function widgetToken(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") {
    const issued = await issueWidgetToken(env)
    return json({ ok: true, token: issued.token, expiresAt: issued.expiresAt })
  }
  await revokeWidgetToken(env)
  return json({ ok: true })
}

async function widgetTasks(
  request: Request, env: Env, access: Access
): Promise<Response> {
  if (request.method === "GET") {
    if (access.scope !== "widget") {
      return failure(403, "SCOPE_DENIED", "Фид читает только виджет.")
    }
    const feed = await getWidgetFeed(env)
    if (!feed) {
      return failure(
        404, "WIDGET_FEED_EMPTY",
        "Фид задач ещё не опубликован: откройте Muninn.")
    }
    return json(feed)
  }
  // PUT — только полный доступ, это гарантирует проверка области
  // в api(): токен виджета сюда не проходит.
  let body: {
    v?: unknown; generation?: unknown; updatedAt?: unknown; payload?: unknown
  } | null
  try {
    body = await request.json()
  } catch {
    return failure(400, "INVALID_JSON", "Ожидался JSON.")
  }
  if (
    !body || typeof body !== "object" || Array.isArray(body) ||
    body.v !== 1 ||
    !Number.isSafeInteger(body.generation) || (body.generation as number) < 0 ||
    !Number.isSafeInteger(body.updatedAt) || (body.updatedAt as number) < 0 ||
    typeof body.payload !== "string" || !body.payload
  ) {
    return failure(400, "INVALID_FEED", "Некорректный фид виджета.")
  }
  // payload — base64(IV || ciphertext), потолок 512 КБ бинарно.
  if (body.payload.length > Math.ceil(WIDGET_FEED_MAX_PAYLOAD / 3) * 4) {
    return failure(413, "TOO_LARGE", "Фид виджета превышает 512 КБ.")
  }
  if (
    body.payload.length % 4 !== 0 ||
    !BASE64_PATTERN.test(body.payload)
  ) {
    return failure(400, "INVALID_FEED", "payload должен быть base64.")
  }
  await putWidgetFeed(env, {
    generation: body.generation as number,
    updatedAt: body.updatedAt as number,
    payload: body.payload as string
  })
  return json({ ok: true })
}

async function api(
  request: Request, env: Env, ctx?: ExecutionContext
): Promise<Response> {
  const url = new URL(request.url)

  // WebSocket сигнала: заголовком не авторизуется, доступ — одноразовый
  // билет в URL. Проверки origin внутри signalSocket.
  if (url.pathname === "/api/v1/signal/ws" && request.method === "GET") {
    return signalSocket(request, env)
  }

  const origin = request.headers.get("Origin")

  // Расширению браузера открыты только приём во входящие и фид задач,
  // и только с токеном виджета.
  const extension =
    (origin?.startsWith("chrome-extension://") ?? false) &&
    (request.headers.get("Authorization") ?? "").startsWith("Bearer mwt_") &&
    ((url.pathname === "/api/v1/inbox" && request.method === "POST") ||
     (url.pathname === "/api/v1/widget/tasks" && request.method === "GET"))

  if (origin && origin !== url.origin && !extension) {
    return failure(
      403,
      "ORIGIN_DENIED",
      "Запрос отклонён."
    )
  }

  if (
    request.headers.get("Sec-Fetch-Site") === "cross-site" && !extension
  ) {
    return failure(
      403,
      "CROSS_SITE_DENIED",
      "Запрос отклонён."
    )
  }

  // 1.0 внешний контур, чтение без полного доступа: публичный снимок
  // по неугадываемому id (ключ во фрагменте ссылки сервер не видит) и
  // AI-пакет по собственному токену mai_… (шифротекст, ключ пакета
  // серверу неизвестен). Создание/список/отзыв — ниже, только full.
  if (url.pathname.startsWith("/api/v1/public/") &&
      request.method === "GET") {
    return readPublicSnapshot(
      request, env, decodeURIComponent(url.pathname.slice(15)))
  }
  if (url.pathname === "/api/v1/ai/package" && request.method === "GET") {
    return readAiPackage(request, env)
  }

  // Главный ключ или токен доверенного устройства. Токен области
  // inbox пускает только в приём вырезок, токен виджета — в приём
  // команд через inbox и чтение своего фида, больше никуда.
  const access: Access | null = await authorized(request, env)
    ? { scope: "full", deviceId: null }
    : await authenticateDevice(request, env) ??
      await authenticateWidget(request, env)

  if (!access) {
    return failure(
      401,
      "UNAUTHORIZED",
      "Нет доступа к серверу."
    )
  }

  const limitedAllowed =
    (url.pathname === "/api/v1/inbox" && request.method === "POST") ||
    (access.scope === "widget" &&
      url.pathname === "/api/v1/widget/tasks" &&
      request.method === "GET")
  if (access.scope !== "full" && !limitedAllowed) {
    return failure(403, "SCOPE_DENIED", "Этому доступу действие запрещено.")
  }

  if (
    url.pathname === "/api/v1/widget/token" &&
    (request.method === "POST" || request.method === "DELETE")
  ) {
    return widgetToken(request, env)
  }
  if (
    url.pathname === "/api/v1/widget/tasks" &&
    (request.method === "GET" || request.method === "PUT")
  ) {
    return widgetTasks(request, env, access)
  }

  // Только полный доступ: ограниченные токены отсечены выше.
  if (url.pathname === "/api/v1/link-preview" && request.method === "POST") {
    const body: { url?: unknown } | null =
      await request.json().catch(() => null)
    const href = typeof body?.url === "string" ? body.url.slice(0, 2000) : ""
    return json({ ok: true, preview: await linkPreview(href) })
  }
  // 1.0 внешний контур: управление только полным доступом.
  if (url.pathname === "/api/v1/public" && request.method === "POST")
    return createPublicSnapshot(request, env)
  if (url.pathname === "/api/v1/public" && request.method === "GET")
    return listPublicSnapshots(env)
  if (url.pathname.startsWith("/api/v1/public/") &&
      request.method === "DELETE")
    return deletePublicSnapshot(
      env, decodeURIComponent(url.pathname.slice(15)))
  if (url.pathname === "/api/v1/ai/grants" && request.method === "POST")
    return createAiGrant(request, env)
  if (url.pathname === "/api/v1/ai/grants" && request.method === "GET")
    return listAiGrants(env)
  if (url.pathname.startsWith("/api/v1/ai/grants/") &&
      request.method === "DELETE")
    return deleteAiGrant(
      env, decodeURIComponent(url.pathname.slice(18)))
  if (url.pathname === "/api/v1/inbox" && request.method === "POST")
    return addInboxItem(request, env, access)
  if (url.pathname === "/api/v1/inbox" && request.method === "GET")
    return listInboxItems(env)
  if (url.pathname === "/api/v1/inbox/ack" && request.method === "POST")
    return ackInboxItems(request, env)

  if (url.pathname === "/api/v1/devices/trust" && request.method === "POST")
    return trustDevice(request, env)

  if (
    url.pathname === "/api/v1/head" &&
    request.method === "GET"
  ) {
    return getHead(env)
  }

  if (
    url.pathname === "/api/v1/vault" &&
    request.method === "GET"
  ) {
    return getVault(env)
  }

  if (url.pathname === "/api/v1/usage" && request.method === "GET")
    return getUsage(env)
  if (url.pathname === "/api/v1/backends" && request.method === "GET")
    return backendsInfo(env)
  if (url.pathname === "/api/v1/mirror/registry" && request.method === "GET")
    return mirrorRegistry(url, env)
  if (url.pathname === "/api/v1/mirror/list" && request.method === "GET")
    return mirrorList(url, env)
  if (url.pathname === "/api/v1/mirror/sync" && request.method === "POST")
    return syncMirror(request, env)
  if (url.pathname === "/api/v1/head2" && request.method === "GET")
    return getHead2(env)
  if (url.pathname === "/api/v1/signal/ticket" &&
      request.method === "POST")
    return signalTicket(env)
  if (url.pathname === "/api/v1/publish" && request.method === "POST")
    return publishHead(request, env, false, ctx)
  if (url.pathname === "/api/v1/rekey" && request.method === "POST")
    return publishHead(request, env, true, ctx)
  if (url.pathname === "/api/v1/objects" && request.method === "GET")
    return listObjects(env)
  if (url.pathname === "/api/v1/cleanup" && request.method === "POST")
    return cleanupObjects(request, env)
  if (url.pathname === "/api/v1/devices" && request.method === "POST")
    return registerDevice(request, env)
  if (url.pathname === "/api/v1/devices" && request.method === "GET")
    return listDevices(env)
  if (url.pathname.startsWith("/api/v1/devices/") &&
      request.method === "DELETE")
    return deleteDevice(
      env, decodeURIComponent(url.pathname.slice(16)))
  if (url.pathname === "/api/v1/objects/exists" && request.method === "POST")
    return checkObjectsExist(request, env)
  if (url.pathname === "/api/v1/backends/test" && request.method === "POST")
    return testBackendConnection(env)
  if (url.pathname.startsWith("/api/v1/objects/")) {
    const id = decodeURIComponent(url.pathname.slice(16))
    if (request.method === "PUT") return putObject(request, env, id, ctx)
    if (request.method === "GET") return getObject(request, env, id, ctx)
  }
  if (
    url.pathname === "/api/v1/storage" &&
    request.method === "GET"
  ) {
    return getStorageStats(env)
  }

  if (
    url.pathname === "/api/v1/vault" &&
    request.method === "PUT"
  ) {
    return saveVault(request, env)
  }

  return failure(
    404,
    "NOT_FOUND",
    "Метод API не найден."
  )
}

export default {
  async fetch(
    request: Request, env: Env, ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname.startsWith("/api/")) {
      return limitAuthFailures(request, async () => {
        try {
          return await api(request, env, ctx)
        } catch (error) {
          if (/daily .*limit|limit exceeded/i.test(
            String((error as Error)?.message))) {
            return failure(503, "QUOTA_EXCEEDED",
              "Исчерпан дневной лимит Cloudflare. Сброс в 00:00 UTC.")
          }
          return failure(
            500,
            "SERVER_ERROR",
            "Внутренняя ошибка облачного хранилища."
          )
        }
      }, undefined, () => authorized(request, env))
    }

    return env.ASSETS!.fetch(request)
  }
}
