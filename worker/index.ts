import { webdavStore } from "./blobstore.js"
import { linkPreview } from "./link-preview.js"
import { limitAuthFailures } from "./rate-limit.js"
import type { Access, Bytes, Env } from "./env.js"
import {
  authenticateDevice, authenticateWidget, revokeWidgetToken
} from "./access.js"
import {
  createAiGrant, createPublicSnapshot, deleteAiGrant,
  deletePublicSnapshot, listAiGrants, listPublicSnapshots,
  readAiPackage, readPublicSnapshot
} from "./external.js"
import {
  MAX_BYTES, OBJECT_ID, adminOnly, encoder, ROOT_SNAPSHOT, UUID_PATTERN,
  authorized, failure, json, sha256, store, validEnvelope
} from "./shared.js"
import { notifySignal, signalSocket, signalTicket } from "./signal.js"
import {
  backendsInfo, deleteDevice, listDevices, mirrorList, mirrorRegistry,
  registerDevice, syncMirror, trustDevice
} from "./devices-mirror.js"
import {
  ackInboxItems, addInboxItem, listInboxItems, widgetTasks, widgetToken
} from "./inbox-widget.js"
import { clipperTargets } from "./clipper.js"
import {
  approvePairing, cancelPairing, claimPairing, createPairing,
  pairingResult, pairingStatus
} from "./pairing.js"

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

async function vaultDelete(
  env: Env, key: string, keepMirror: boolean = false
): Promise<void> {
  // 1.0.15 (H3): автоматическая уборка по full-токену зеркало не
  // трогает так же, как ручной cleanup.
  await store(env).deleteDetailed(key, { keepMirror })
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

async function saveVault(
  request: Request, env: Env, access: Access
): Promise<Response> {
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

  await pruneHistory(env, 3, !access.admin).catch(() => {})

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
async function pruneHistory(
  env: Env, keep: number = 3, keepMirror: boolean = false
): Promise<void> {
  const { results } = await env.DB.prepare(`
    SELECT snapshot_id, object_key FROM cloud_snapshots
    ORDER BY sequence DESC LIMIT -1 OFFSET ?`).bind(keep)
    .all<{ snapshot_id: string; object_key: string }>()
  for (const row of results ?? []) {
    await vaultDelete(env, row.object_key, keepMirror).catch(() => {})
    await env.DB.prepare(
      "DELETE FROM cloud_snapshots WHERE snapshot_id = ?"
    ).bind(row.snapshot_id).run().catch(() => {})
  }
}

const KINDS = ["header","manifest","note","attachment"]

async function getHead2(env: Env): Promise<Response> {
  let row: { manifest_id: string; generation: number; saved_at: number
    header?: string | null } | null = null
  try {
    row = await env.DB.prepare(
      "SELECT manifest_id, generation, saved_at, header " +
      "FROM cloud_head WHERE id = 1")
      .first<{ manifest_id: string; generation: number
        saved_at: number; header: string | null }>()
  } catch {
    row = await env.DB.prepare(
      "SELECT manifest_id, generation, saved_at FROM cloud_head WHERE id = 1")
      .first<{ manifest_id: string; generation: number; saved_at: number }>()
  }
  // 1.0.9: хэш текущего заголовка — клиент замечает смену пароля
  // на другом устройстве при обычном опросе головы, без скачивания
  // самого заголовка каждый раз.
  const headerSha256 = row?.header
    ? await sha256(new TextEncoder().encode(row.header))
    : null
  return json({ ok: true, exists: Boolean(row),
    manifestId: row?.manifest_id ?? null,
    generation: row?.generation ?? null,
    savedAt: row?.saved_at ?? null,
    headerSha256 })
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

// 1.0.6: предыдущие заголовки хранилища. Перезапись header —
// единственная разрушительная операция, доступная полному токену
// без знания пароля: история делает её обратимой (вручную через
// D1, API чтения нет — старые обёртки ключа по токену не отдаём).
// Устойчиво к отсутствию таблицы 0012: история просто не пишется.
// 1.0.7: записи моложе 30 дней не удаляются никогда — иначе
// атакующий с полным токеном вытеснял настоящий заголовок из
// истории одиннадцатью мусорными записями (аудит 1.0.6). Старые
// записи обрезаются до последних 50. Дополнительно смена
// заголовка ограничена по частоте: не более 10 перезаписей за
// скользящие сутки по записям истории (легитимно заголовок
// меняется при смене пароля, recovery и обслуживании — редко).
const HEADER_HISTORY_KEEP_OLD = 50
const HEADER_HISTORY_MIN_AGE_MS = 30 * 24 * 60 * 60 * 1000
const HEADER_CHANGE_LIMIT = 10
const HEADER_CHANGE_WINDOW_MS = 24 * 60 * 60 * 1000
// Один запрос с огромным generation навсегда запер бы публикации.
const GENERATION_STEP_MAX = 1000
const SCHEMA_MISSING = /no such (table|column)/i

// 1.0.9: счётчик смен заголовка — отдельная таблица
// header_change_log, а не записи истории: дедупликация истории
// позволяла обойти лимит параллельными запросами (все читали один
// предыдущий заголовок, история писала одну запись на всех).
// null — таблицы нет: лимит молча пропускается, как и история.
async function headerChangesInWindow(env: Env): Promise<number | null> {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM header_change_log WHERE created_at > ?")
      .bind(Date.now() - HEADER_CHANGE_WINDOW_MS)
      .first<{ n: number }>()
    return row ? Number(row.n) : 0
  } catch {
    return null
  }
}

async function logHeaderChange(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      "INSERT INTO header_change_log (created_at) VALUES (?)")
      .bind(Date.now()).run()
    await env.DB.prepare(
      "DELETE FROM header_change_log WHERE created_at <= ?")
      .bind(Date.now() - HEADER_CHANGE_WINDOW_MS).run()
  } catch { /* нет таблицы 0013 — смену не ломаем */ }
}

// 1.0.9: атомарная смена заголовка в cloud_head. Условие header IS
// предыдущий делает параллельные перезаписи невозможными: выигрывает
// одна, остальные получают conflict. Условие лимита входит в тот же
// UPDATE, поэтому проверка и запись не расходятся во времени.
// header IS NULL в условии — legacy: заголовок жил только в KV,
// колонка ещё пуста, первая смена её заполняет.
// "norow" — строки cloud_head ещё нет (создание хранилища):
// заголовок ляжет в KV/реестр, строку создаст публикация.
async function claimHeader(
  env: Env, previous: string | null, next: string, rateLimit: boolean
): Promise<"ok" | "conflict" | "rate" | "norow"> {
  if (previous === next) return "ok"
  const counted = Boolean(previous)
  const run = async (withLimit: boolean) => {
    const sql = "UPDATE cloud_head SET header = ? WHERE id = 1 " +
      "AND (header IS ? OR header IS NULL)" +
      (withLimit
        ? " AND (SELECT COUNT(*) FROM header_change_log " +
          "WHERE created_at > ?) < ?"
        : "")
    const args: unknown[] = [next, previous]
    if (withLimit)
      args.push(Date.now() - HEADER_CHANGE_WINDOW_MS, HEADER_CHANGE_LIMIT)
    return env.DB.prepare(sql).bind(...args).run()
  }
  let result: D1Result
  try {
    result = await run(rateLimit && counted)
  } catch {
    try {
      result = await run(false)
    } catch (error) {
      // Только старая схема; сбой D1 не должен отключать CAS.
      if (SCHEMA_MISSING.test(String(error))) return "norow"
      throw error
    }
  }
  if (result.meta.changes === 1) {
    if (counted) await logHeaderChange(env)
    return "ok"
  }
  let row: { header: string | null } | null = null
  try {
    row = await env.DB.prepare(
      "SELECT header FROM cloud_head WHERE id = 1")
      .first<{ header: string | null }>()
  } catch {
    return "norow"
  }
  if (!row) {
    // Строки головы нет, а заголовок уже есть (KV без публикации):
    // атомарно заявить негде, но лимит частоты всё равно ведём
    // счётчиком последовательно.
    if (previous && rateLimit) {
      const changes = await headerChangesInWindow(env)
      if (changes !== null && changes >= HEADER_CHANGE_LIMIT)
        return "rate"
      await logHeaderChange(env)
      return "ok"
    }
    return "norow"
  }
  if (row.header !== previous && row.header !== null) return "conflict"
  if (rateLimit && counted) {
    const changes = await headerChangesInWindow(env)
    if (changes !== null && changes >= HEADER_CHANGE_LIMIT) return "rate"
  }
  return "conflict"
}

function headerRateLimited(): Response {
  return failure(429, "HEADER_RATE_LIMITED",
    "Заголовок хранилища менялся слишком часто. " +
    "Повторите позже или восстановите доступ через смену ключа с отзывом.")
}

async function currentHeaderText(env: Env): Promise<string | null> {
  try {
    const head = await env.DB.prepare(
      "SELECT header FROM cloud_head WHERE id = 1")
      .first<{ header: string | null }>()
    if (head?.header) return head.header
  } catch { /* до миграции 0006 колонки нет */ }
  try {
    const bytes = await vaultGet(env, "objects/header", "header")
    if (bytes) return new TextDecoder().decode(bytes as Uint8Array)
  } catch { /* заголовка ещё нет */ }
  return null
}

async function saveHeaderHistory(
  env: Env, previous: string | null, next: string, source: string
): Promise<void> {
  if (!previous || previous === next) return
  // Легитимный заголовок < 16 КиБ (потолок rekey); мусорный
  // большой header в историю целиком не тащим, но маркер смены
  // пишем: иначе атакующий обходил лимит частоты, чередуя
  // oversize-мусор, который в историю не попадал и не считался.
  const stored = previous.length > 16384 ? "" : previous
  try {
    const digest = await sha256(new TextEncoder().encode(previous))
    // Дедуп подряд идущих: архивация до записи при сбое оставит
    // текущий заголовок в истории, повтор не должен её забивать.
    await env.DB.prepare(
      "INSERT INTO header_history (header, sha256, source, created_at) " +
      "SELECT ?, ?, ?, ? WHERE NOT EXISTS (" +
      "SELECT 1 FROM header_history WHERE sha256 = ? AND id = (" +
      "SELECT MAX(id) FROM header_history))")
      .bind(stored, digest, source, Date.now(), digest).run()
    // 1.0.7: моложе 30 дней не трогаем; старые обрезаем до
    // последних HEADER_HISTORY_KEEP_OLD записей в целом.
    await env.DB.prepare(
      "DELETE FROM header_history WHERE created_at < ? AND id NOT IN (" +
      "SELECT id FROM header_history ORDER BY id DESC LIMIT ?)")
      .bind(Date.now() - HEADER_HISTORY_MIN_AGE_MS,
        HEADER_HISTORY_KEEP_OLD).run()
  } catch { /* нет таблицы 0012 — перезапись не ломаем */ }
}

// 1.0.15 (аудит P1-1): запись объекта заявляется в реестре ДО
// blob. Раньше два параллельных dedup-PUT одного objectId с разным
// IV оба видели пустой реестр, оба писали blob (Koofr — секунды,
// зеркало могло отказать одному) и unconditional upsert ставил в
// реестр sha того, кто финишировал последним, при blob другого:
// GET — INTEGRITY_ERROR навсегда, dedup-повтор подтверждал битое.
//
// Claim: INSERT ... ON CONFLICT DO NOTHING (или условный UPDATE при
// ремонте) с created_at = now + lease. Будущий created_at — маркер
// «запись в полёте» без смены схемы: cleanup/prune такие строки не
// трогают (cutoff в прошлом), exists/dedup touch их не освежает.
// После записи blob claim подтверждается created_at = now условным
// UPDATE по (sha, lease); сбой blob откатывает claim (свежую строку
// удаляет, ремонтную возвращает к прежним значениям).
// Проигравший гонку dedup-PUT ждёт подтверждения и проверяет blob
// по sha реестра, а не подтверждает вслепую; подтверждённая строка
// с отсутствующим/чужим blob чинится ремонтной перезаписью — в том
// числе не-dedup PUT с совпавшим sha больше не отвечает 201,
// ничего не записав.
const OBJECT_CLAIM_LEASE_MS = 180_000
const OBJECT_CLAIM_WAIT_MS = 20_000

interface ObjectRow {
  content_sha256: string
  kind: string
  encrypted_size: number
  created_at: number
}

async function objectRow(env: Env, id: string): Promise<ObjectRow | null> {
  return env.DB.prepare(
    "SELECT content_sha256, kind, encrypted_size, created_at " +
    "FROM cloud_objects WHERE object_id = ?"
  ).bind(id).first<ObjectRow>()
}

// Ждём, пока параллельная запись подтвердит или откатит claim.
// false — lease ещё действует дольше ожидания: клиент повторит
// сохранение позже, а не получит подтверждение несуществующего.
async function waitObjectClaim(env: Env, id: string): Promise<boolean> {
  const deadline = Date.now() + OBJECT_CLAIM_WAIT_MS
  let delay = 250
  for (;;) {
    const row = await objectRow(env, id)
    if (!row || Number(row.created_at) <= Date.now()) return true
    const left = deadline - Date.now()
    if (left <= 0) return false
    await new Promise(resolve =>
      setTimeout(resolve, Math.min(delay, left)))
    delay = Math.min(delay * 2, 2000)
  }
}

async function writeClaimedObject(
  env: Env, id: string, kind: string, bytes: Uint8Array,
  checksum: string, lease: number, previous: ObjectRow | null,
  ctx?: ExecutionContext | null
): Promise<Response> {
  try {
    await vaultPut(env, "objects/" + id, new Uint8Array(bytes), kind)
  } catch (error) {
    // Откат claim: свежая строка удаляется, ремонтная возвращается
    // к прежним sha/размеру/created_at, чтобы реестр не терял
    // объект из-за транзиентного отказа хранилища.
    try {
      if (previous) {
        await env.DB.prepare(
          "UPDATE cloud_objects SET encrypted_size = ?, " +
          "content_sha256 = ?, created_at = ? WHERE object_id = ? " +
          "AND content_sha256 = ? AND created_at = ?"
        ).bind(previous.encrypted_size, previous.content_sha256,
          previous.created_at, id, checksum, lease).run()
      } else {
        await env.DB.prepare(
          "DELETE FROM cloud_objects WHERE object_id = ? " +
          "AND content_sha256 = ? AND created_at = ?"
        ).bind(id, checksum, lease).run()
      }
    } catch { /* lease истечёт, повторная запись починит */ }
    // Не глотаем причину: клиент покажет её пользователю вместо
    // голого 500 (например, дневной лимит записей KV).
    return failure(503, "STORAGE_WRITE_FAILED",
      "Хранилище отказало в записи: " +
      String((error as Error)?.message || error).slice(0, 160))
  }
  const confirmed = await env.DB.prepare(
    "UPDATE cloud_objects SET created_at = ? WHERE object_id = ? " +
    "AND content_sha256 = ? AND created_at = ?"
  ).bind(Date.now(), id, checksum, lease).run()
  if (confirmed.meta.changes !== 1) {
    // Lease истёк за время записи blob и строку успел заявить
    // другой PUT: наш blob мог перезаписать его. Честный отказ —
    // повторное сохранение проверит sha и починит расхождение.
    return failure(409, "OBJECT_CONFLICT",
      "Объект изменён параллельной записью. Повторите сохранение.")
  }
  edgeCachePut(ctx, id, checksum, bytes)
  return json({ ok: true, objectId: id, size: bytes.byteLength }, 201)
}

async function putObject(
  request: Request, env: Env, id: string,
  ctx?: ExecutionContext | null, access?: Access
): Promise<Response> {
  const kind = request.headers.get("X-Muninn-Kind") || ""
  if (!OBJECT_ID.test(id) || !KINDS.includes(kind))
    return failure(400, "INVALID_OBJECT", "Некорректный объект.")
  // 1.0.6: заголовок — только объект header, и наоборот. Иначе любой
  // объект перезаписывался мусором под видом заголовка в обход
  // защиты от конфликта ниже.
  if ((id === "header") !== (kind === "header"))
    return failure(400, "INVALID_OBJECT", "Некорректный объект.")
  let bytes: Uint8Array
  try { bytes = await readLimitedBody(request) }
  catch { return failure(413, "TOO_LARGE", "Объект слишком большой.") }
  const checksum = await sha256(bytes)
  if (kind === "header") {
    // 1.0.28 (К2): заголовок хранилища пишет только главный ключ.
    if (access && !access.admin) return adminOnly(access)!
    return putHeaderObject(request, env, bytes, checksum)
  }
  const dedup = request.headers.get("X-Muninn-Dedup") === "1"

  for (let round = 0; round < 4; round++) {
    const existing = await objectRow(env, id)
    // 1.0.6: тип существующего объекта не меняется перезаписью,
    // независимо от dedup.
    if (existing && existing.kind !== kind) {
      return failure(409, "OBJECT_CONFLICT",
        "Объект уже существует с другим типом.")
    }
    if (!existing) {
      const lease = Date.now() + OBJECT_CLAIM_LEASE_MS
      const claim = await env.DB.prepare(
        "INSERT INTO cloud_objects " +
        "(object_id, kind, encrypted_size, content_sha256, created_at) " +
        "VALUES (?, ?, ?, ?, ?) ON CONFLICT(object_id) DO NOTHING"
      ).bind(id, kind, bytes.byteLength, checksum, lease).run()
      if (claim.meta.changes === 1) {
        return writeClaimedObject(
          env, id, kind, bytes, checksum, lease, null, ctx)
      }
      continue // гонку выиграл другой PUT — перечитываем строку
    }
    if (!dedup && existing.content_sha256 !== checksum) {
      return failure(409, "OBJECT_CONFLICT",
        "Объект уже существует с другим содержимым.")
    }
    if (Number(existing.created_at) > Date.now()) {
      // Параллельная запись ещё не подтвердила blob. Dedup с другим
      // IV подтверждает только после подтверждения и проверки sha.
      if (!await waitObjectClaim(env, id)) {
        return failure(503, "OBJECT_IN_FLIGHT",
          "Объект сейчас записывается с другого устройства. " +
          "Повторите сохранение позже.")
      }
      continue
    }
    // Подтверждённая строка: blob обязан совпадать с sha реестра.
    // Проверка чтением, а не HEAD: blob того же размера с чужими
    // байтами (расхождение после гонки 1.0.14) HEAD не отличает.
    // Dedup другого размера, как и раньше, считается устаревшей
    // записью прежнего клиента и перезаписывается без проверки.
    const sizeMismatch = dedup &&
      Number(existing.encrypted_size) !== bytes.byteLength
    const found = sizeMismatch ? { bytes: null } : await store(env).get(
      "objects/" + id, kind,
      async candidate => await sha256(candidate) ===
        existing.content_sha256)
    if (found.bytes) {
      if (dedup) {
        await env.DB.prepare(
          "UPDATE cloud_objects SET created_at = ? " +
          "WHERE object_id = ? AND created_at < ?"
        ).bind(Date.now(), id, Date.now() - 300000).run()
        // Keyed-CAS: objectId детерминированно выведен из
        // HMAC(dedupKey, plaintext). Повторная заливка того же
        // контента с новым случайным IV идемпотентна — не
        // перезаписываем Koofr и не отдаём ложный 409.
        return json({
          ok: true,
          objectId: id,
          size: bytes.byteLength,
          deduplicated: true
        }, 200)
      }
      return json({ ok: true, objectId: id, size: bytes.byteLength }, 201)
    }
    // Blob отсутствует или не совпадает с реестром: ремонт условным
    // claim по прежним (sha, created_at). Проигравший ремонтную
    // гонку перечитает строку и дождётся подтверждения выше.
    const lease = Date.now() + OBJECT_CLAIM_LEASE_MS
    const claim = await env.DB.prepare(
      "UPDATE cloud_objects SET encrypted_size = ?, " +
      "content_sha256 = ?, created_at = ? WHERE object_id = ? " +
      "AND content_sha256 = ? AND created_at = ?"
    ).bind(bytes.byteLength, checksum, lease, id,
      existing.content_sha256, existing.created_at).run()
    if (claim.meta.changes !== 1) continue
    return writeClaimedObject(
      env, id, kind, bytes, checksum, lease, existing, ctx)
  }
  return failure(503, "OBJECT_IN_FLIGHT",
    "Объект сейчас записывается с другого устройства. " +
    "Повторите сохранение позже.")
}

// 1.0.28 (К2): серверная проверка формата конверта заголовка.
function validHeaderText(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    const box = (v: unknown) => typeof v === "object" && v !== null &&
      typeof (v as { iv?: unknown }).iv === "string" &&
      typeof (v as { cipher?: unknown }).cipher === "string"
    return parsed.format === "muninn-v1" &&
      typeof parsed.vaultId === "string" &&
      /^[0-9a-f-]{36}$/i.test(parsed.vaultId) &&
      box(parsed.passwordBox) && box(parsed.recoveryBox) &&
      box(parsed.dataBox)
  } catch { return false }
}

async function putHeaderObject(
  request: Request, env: Env, bytes: Uint8Array, checksum: string
): Promise<Response> {
  const existing = await objectRow(env, "header")
  if (existing && existing.kind !== "header") {
    return failure(409, "OBJECT_CONFLICT",
      "Объект уже существует с другим типом.")
  }
  // 1.0.6: CAS заголовка. Клиент, перезаписывающий header при смене
  // пароля/восстановлении, присылает хэш заголовка, который видел;
  // расхождение — кто-то успел сменить заголовок, перезапись
  // отклоняется. Без заголовка запроса поведение прежнее (старые
  // клиенты), но предыдущая версия всё равно уйдёт в историю ниже.
  const previousHeader = await currentHeaderText(env)
  const expected = request.headers.get(
    "X-Muninn-Expected-Header-Sha256")
  // 1.0.28 (К2): формат заголовка проверяем на сервере — мусор
  // вместо конверта не принимается, даже от главного ключа.
  if (!validHeaderText(new TextDecoder().decode(bytes)))
    return failure(400, "INVALID_HEADER", "Некорректный заголовок хранилища.")
  if (previousHeader && expected === null)
    return failure(409, "OBJECT_CONFLICT",
      "Заголовок хранилища изменён на другом устройстве.")
  if (expected !== null) {
    if (expected !== "none" && !/^[0-9a-f]{64}$/.test(expected)) {
      return failure(400, "INVALID_OBJECT", "Некорректный объект.")
    }
    const currentDigest = previousHeader
      ? await sha256(new TextEncoder().encode(previousHeader))
      : "none"
    if (expected !== currentDigest) {
      return failure(409, "OBJECT_CONFLICT",
        "Заголовок хранилища изменён на другом устройстве.")
    }
  }
  // 1.0.9: смена заголовка заявляется атомарно в cloud_head до
  // записи в KV: параллельные перезаписи и обход лимита частоты
  // закрыты одним UPDATE (см. claimHeader). Первая запись при
  // создании и повтор тех же байтов не считаются.
  const nextHeader = new TextDecoder().decode(bytes)
  const claim = await claimHeader(env, previousHeader, nextHeader, true)
  if (claim === "conflict") {
    return failure(409, "OBJECT_CONFLICT",
      "Заголовок хранилища изменён на другом устройстве.")
  }
  if (claim === "rate") return headerRateLimited()
  const headerClaimed = claim === "ok" && previousHeader !== nextHeader
  if (claim === "ok") {
    // Архивируем предыдущий: сбой дальше не должен его терять.
    // Пишет только выигравший claim, а не все параллельные.
    await saveHeaderHistory(env, previousHeader, nextHeader, "put")
  }
  try {
    await vaultPut(env, "objects/header", new Uint8Array(bytes), "header")
  } catch (error) {
    // Заявленный в cloud_head заголовок откатываем, если KV не
    // принял запись: иначе голова указывала бы на заголовок,
    // которого нет в хранилище объектов.
    if (headerClaimed) {
      await env.DB.prepare(
        "UPDATE cloud_head SET header = ? WHERE id = 1 AND header IS ?")
        .bind(previousHeader, nextHeader)
        .run().catch(() => {})
    }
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
    .bind("header", "header", bytes.byteLength, checksum, Date.now()).run()
  if (!headerClaimed) {
    // Создание хранилища: строки cloud_head ещё не было, claim
    // не сработал. Если строка появилась пустой — заполняем,
    // но чужой заголовок не перезаписываем.
    try {
      await env.DB.prepare(
        "UPDATE cloud_head SET header = ? WHERE id = 1 AND header IS NULL")
        .bind(nextHeader).run()
    } catch {}
  }
  return json({ ok: true, objectId: "header", size: bytes.byteLength }, 201)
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
      `SELECT object_id, kind, created_at FROM cloud_objects WHERE object_id IN (${placeholders})`
    ).bind(...slice).all<{
      object_id: string; kind: string; created_at: number
    }>()
    await env.DB.prepare(
      `UPDATE cloud_objects SET created_at = ? WHERE object_id IN (${placeholders}) AND created_at < ?`
    ).bind(Date.now(), ...slice, Date.now() - 300000).run()
    for (const row of results ?? []) {
      // 1.0.15: строка с будущим created_at — claim записи в
      // полёте, blob ещё не подтверждён. Клиент получит «нет» и
      // dedup-PUT дождётся подтверждения, а не опубликует ссылку
      // на объект, чья запись может откатиться.
      if (row?.object_id && Number(row.created_at) <= Date.now()) {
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

// 1.0.31: точки восстановления — пять последних манифестов и по
// одному (последнему) на день за 30 дней, по дате ПУБЛИКАЦИИ
// (published_at; у манифестов до миграции 0015 — created_at).
// Та же логика выбора на клиенте (src/core/restore-points.ts):
// клиент защищает зависимости точек при GC, сервер — сами манифесты.
interface ManifestRow {
  object_id: string
  published_at: number
  encrypted_size?: number
  generation?: number | null
}

async function manifestRows(env: Env): Promise<ManifestRow[]> {
  try {
    const { results } = await env.DB.prepare(
      "SELECT o.object_id, " +
      "COALESCE(o.published_at, o.created_at) AS published_at, " +
      "o.encrypted_size, p.generation FROM cloud_objects o " +
      "LEFT JOIN restore_points p ON p.manifest_id = o.object_id " +
      "WHERE o.kind = 'manifest' AND o.created_at <= ? " +
      "ORDER BY published_at DESC LIMIT 400"
    ).bind(Date.now()).all<ManifestRow>()
    return results ?? []
  } catch {
    // Схема до 0015: published_at/restore_points ещё нет.
    const { results } = await env.DB.prepare(
      "SELECT object_id, created_at AS published_at, encrypted_size " +
      "FROM cloud_objects WHERE kind = 'manifest' AND created_at <= ? " +
      "ORDER BY created_at DESC LIMIT 400"
    ).bind(Date.now()).all<ManifestRow>()
    return results ?? []
  }
}

function restorePointIds(rows: ManifestRow[], now = Date.now()): Set<string> {
  const keep = new Set<string>()
  const days = new Set<string>()
  const horizon = now - 30 * 86400000
  rows.forEach((row, index) => {
    if (index < 5) keep.add(row.object_id)
    if (!Number.isFinite(row.published_at)) return
    const day = new Date(row.published_at).toISOString().slice(0, 10)
    if (row.published_at >= horizon && !days.has(day)) {
      days.add(day)
      keep.add(row.object_id)
    }
  })
  return keep
}

async function listRestorePoints(env: Env): Promise<Response> {
  const head = await env.DB.prepare(
    "SELECT manifest_id FROM cloud_head WHERE id = 1"
  ).first<{ manifest_id: string }>().catch(() => null)
  const rows = await manifestRows(env)
  const keep = restorePointIds(rows)
  if (head?.manifest_id) keep.add(head.manifest_id)
  return json({
    ok: true,
    points: rows.filter(r => keep.has(r.object_id)).map(r => ({
      manifestId: r.object_id,
      publishedAt: Number(r.published_at),
      ...(r.generation != null ? { generation: Number(r.generation) } : {}),
      size: Number(r.encrypted_size ?? 0),
      current: r.object_id === head?.manifest_id
    }))
  })
}

// Старые манифесты быстро заполнили бы 500 МБ D1: точки
// восстановления не трогаем, остальные вычищаем по 3 за раз
// из-за лимита подзапросов.
async function pruneManifests(
  env: Env, currentId: string, keepMirror: boolean = false
): Promise<void> {
  if (env.NOTES_DB !== "d1") return
  try {
    const rows = (await manifestRows(env))
      .filter(r => r.published_at < Date.now() - 600000)
    const keep = restorePointIds(rows)
    keep.add(currentId)
    const doomed = rows.filter(r => !keep.has(r.object_id)).slice(0, 3)
    for (const { object_id } of doomed) {
      await vaultDelete(env, "objects/" + object_id, keepMirror)
      await env.DB.prepare("DELETE FROM cloud_objects WHERE object_id = ?")
        .bind(object_id).run()
      await env.DB.prepare(
        "DELETE FROM restore_points WHERE manifest_id = ?")
        .bind(object_id).run().catch(() => {})
    }
  } catch { /* уборка не должна ломать сохранение */ }
}

async function publishHead(
  request: Request, env: Env, access: Access, rekey: boolean = false,
  ctx: ExecutionContext | null = null
): Promise<Response> {
  let body: {
    expectedManifestId?: unknown; manifestId?: unknown
    generation?: unknown; header?: unknown; revokeAccess?: unknown
    expectedHeaderSha256?: unknown
  } | null
  try { body = await request.json() } catch {
    return failure(400, "INVALID_JSON", "Некорректные данные.")
  }
  const { expectedManifestId, manifestId, generation, header,
    revokeAccess, expectedHeaderSha256 } =
    (body ?? {}) as {
      expectedManifestId?: string | null; manifestId?: string
      generation?: number; header?: string; revokeAccess?: boolean
      expectedHeaderSha256?: string
    }
  if (rekey && (typeof header !== "string" || !header || header.length > 16384 ||
      !expectedManifestId))
    return failure(400, "INVALID_PUBLISH", "Некорректная смена ключа.")
  // 1.0.18 (E): отзыв всех доступов при ротации — только главный
  // ключ. Full-токен устройства не должен сносить публичные
  // ссылки, AI-доступы и остальные устройства одним вызовом.
  // 1.0.28 (К2): смена заголовка через rekey — тоже только главный
  // ключ, иначе подмена обходила запрет на PUT header.
  if (rekey && !access.admin)
    return failure(403, "ADMIN_ONLY",
      "Смена пароля и ключа требует главный ключ сервера.")
  if (rekey && !validHeaderText(header as string))
    return failure(400, "INVALID_HEADER", "Некорректный заголовок хранилища.")
  if (rekey && revokeAccess === true && !access.admin)
    return failure(403, "ADMIN_ONLY",
      "Отзыв всех доступов при смене ключа требует главный ключ сервера.")
  if (!OBJECT_ID.test(manifestId || "") ||
      !(expectedManifestId === null || OBJECT_ID.test(expectedManifestId || "")) ||
      !Number.isSafeInteger(generation) || (generation as number) < 1)
    return failure(400, "INVALID_PUBLISH", "Некорректная публикация.")
  // 1.0.15: манифест с будущим created_at — claim записи в полёте,
  // blob ещё не подтверждён: публиковать ссылку на него нельзя.
  const manifest = await env.DB.prepare(
    "SELECT object_id FROM cloud_objects WHERE object_id = ? " +
    "AND kind = 'manifest' AND created_at <= ?"
  ).bind(manifestId, Date.now()).first()
  if (!manifest) return failure(400, "MANIFEST_MISSING", "Манифест не загружен.")
  const now = Date.now()
  // 1.0.6: предыдущий заголовок — в историю после успешной ротации.
  const previousHeader = rekey ? await currentHeaderText(env) : null
  // 1.0.9: CAS заголовка и для rekey. Смена пароля не двигает ни
  // manifest, ни generation, поэтому без хэша устаревшее устройство
  // полной ротацией молча откатывало смену пароля с другого
  // устройства. Старые клиенты хэш не шлют — для них прежнее
  // поведение, но атомарное условие ниже всё равно применяется.
  if (rekey && expectedHeaderSha256 !== undefined) {
    if (typeof expectedHeaderSha256 !== "string" ||
        (expectedHeaderSha256 !== "none" &&
          !/^[0-9a-f]{64}$/.test(expectedHeaderSha256)))
      return failure(400, "INVALID_PUBLISH", "Некорректная смена ключа.")
    const currentDigest = previousHeader
      ? await sha256(new TextEncoder().encode(previousHeader))
      : "none"
    if (expectedHeaderSha256 !== currentDigest)
      return failure(409, "OBJECT_CONFLICT",
        "Заголовок хранилища изменён на другом устройстве.")
  }
  // 1.0.7/1.0.9: обычный rekey под тем же лимитом частоты, что и
  // PUT header, иначе лимит обходился ротацией; условие лимита и
  // атомарность заголовка — прямо в UPDATE. Исключение —
  // rekey+revokeAccess: критичный путь восстановления при краже
  // устройства, атакующий не должен запереть владельца, исчерпав
  // лимит; после отзыва токены устройств мертвы.
  const rekeyCounted = rekey && Boolean(previousHeader) &&
    previousHeader !== header
  const rekeyLimited = rekeyCounted && revokeAccess !== true
  let result: D1Result
  if (rekey) {
    const runRekey = (withLimit: boolean) => env.DB.prepare(
      "UPDATE cloud_head SET manifest_id = ?, generation = ?, " +
      "saved_at = ?, header = ? WHERE id = 1 AND manifest_id = ? " +
      "AND generation < ? AND ? - generation <= ? " +
      "AND (header IS ? OR header IS NULL)" +
      (withLimit
        ? " AND (SELECT COUNT(*) FROM header_change_log " +
          "WHERE created_at > ?) < ?"
        : ""))
      .bind(manifestId, generation, now, header, expectedManifestId,
        generation, generation, GENERATION_STEP_MAX, previousHeader,
        ...(withLimit
          ? [now - HEADER_CHANGE_WINDOW_MS, HEADER_CHANGE_LIMIT]
          : []))
      .run()
    try {
      result = await runRekey(rekeyLimited)
    } catch {
      result = await runRekey(false)
    }
  } else if (expectedManifestId === null) {
    result = await env.DB.prepare(`INSERT INTO cloud_head
      (id, manifest_id, generation, saved_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`).bind(manifestId, generation, now).run()
  } else {
    result = await env.DB.prepare(`UPDATE cloud_head
      SET manifest_id = ?, generation = ?, saved_at = ?
      WHERE id = 1 AND manifest_id = ? AND generation < ?
      AND ? - generation <= ?`)
      .bind(manifestId, generation, now, expectedManifestId, generation,
        generation, GENERATION_STEP_MAX).run()
  }
  if (result.meta.changes !== 1) {
    if (rekey) {
      // Различаем причины: заголовок успели сменить, манифест
      // ушёл вперёд или исчерпан лимит частоты.
      const current = await currentHeaderText(env)
      if (current !== previousHeader)
        return failure(409, "OBJECT_CONFLICT",
          "Заголовок хранилища изменён на другом устройстве.")
      if (rekeyLimited) {
        const changes = await headerChangesInWindow(env)
        if (changes !== null && changes >= HEADER_CHANGE_LIMIT)
          return headerRateLimited()
      }
    }
    return failure(409, "REVISION_CONFLICT", "Хранилище изменено на другом устройстве.")
  }
  if (rekey) {
    await saveHeaderHistory(env, previousHeader, header!, "rekey")
    if (rekeyCounted) await logHeaderChange(env)
  }
  let revokeFailed = false
  if (rekey && revokeAccess === true) {
    // Ротация из-за подозрения на взлом: старые токены устройств
    // и виджета умирают вместе со старым ключом. Главный ключ
    // сервера не трогаем — им владелец войдёт и перевыпустит.
    // Ключ уже сменён, поэтому ошибку не бросаем, а сообщаем.
    // Отсутствие таблицы (старая схема) ошибкой не считается.
    const revoke = async (job: () => Promise<unknown>) => {
      try { await job() } catch (error) {
        if (!SCHEMA_MISSING.test(String(error))) revokeFailed = true
      }
    }
    const wipe = (table: string) =>
      revoke(() => env.DB.prepare("DELETE FROM " + table).run())
    await wipe("device_tokens")
    await revoke(() => revokeWidgetToken(env))
    // 1.0.6: внешний контур отзывается целиком — публичные снимки
    // и AI-доступы не должны переживать ротацию из-за взлома.
    await wipe("external_payload_chunks")
    await wipe("public_snapshots")
    await wipe("ai_grants")
  }
  // 1.0.31: точка восстановления на каждую публикацию; дата — момент
  // публикации, а не загрузки объекта и не проверки наличия.
  try {
    await env.DB.prepare(
      "INSERT INTO restore_points (manifest_id, generation, published_at) " +
      "VALUES (?, ?, ?) ON CONFLICT(manifest_id) DO UPDATE SET " +
      "generation = excluded.generation, " +
      "published_at = excluded.published_at"
    ).bind(manifestId, generation, now).run()
    await env.DB.prepare(
      "UPDATE cloud_objects SET published_at = ? WHERE object_id = ?")
      .bind(now, manifestId).run()
  } catch { /* схема до 0015 — публикацию не ломаем */ }
  if (!rekey) await pruneManifests(env, manifestId!, !access.admin)
  notifySignal(env, ctx, generation!)
  return json({
    ok: true, manifestId, generation, savedAt: now,
    ...(revokeFailed ? { revokeFailed: true } : {})
  })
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
async function cleanupObjects(
  request: Request, env: Env, access: Access
): Promise<Response> {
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
    // 1.0.6: generation обязателен — без него проверка свежести
    // плана обходилась простым пропуском поля.
    !Number.isSafeInteger(generation) || (generation as number) < 1
  ) {
    return failure(400, "INVALID_CLEANUP", "Некорректный список объектов.")
  }

  const head = await env.DB.prepare(
    "SELECT manifest_id, generation FROM cloud_head WHERE id = 1"
  ).first<{ manifest_id: string; generation: number }>()

  if (generation !== head?.generation) {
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
  // 1.0.31: манифесты точек восстановления cleanup не удаляет даже
  // по прямому списку старого клиента. Зависимости точек защищает
  // клиент, расшифровывая манифесты перед планированием GC.
  const pointIds = restorePointIds(await manifestRows(env).catch(() => []))
  const ids = [...new Set(deleteIds)]
    .filter(id => id !== "header" && id !== head?.manifest_id &&
      !pointIds.has(id))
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
  // 1.0.15 (H3): обычная GC по реестру доверенному устройству
  // разрешена, но копию в зеркале удаляет только главный ключ:
  // зеркало — точка восстановления, full-токен её не уничтожает.
  // Копии остаются в зеркале лишними файлами (видны в панели
  // зеркала) до ручной чистки владельцем.
  const keepMirror = !access.admin
  const failedRows: typeof rows = []
  let deleted = 0
  let freedBytes = 0
  let next = 0
  const worker = async () => {
    while (next < rows.length) {
      const row = rows[next++]
      const result = await blob.deleteDetailed(
        "objects/" + row.object_id, { keepMirror })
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
    freedBytes,
    // Клиент может честно показать, что зеркало не трогали.
    ...(keepMirror && blob.describe().mirror
      ? { mirrorKept: deleted } : {})
  })
}

// Внешний API быстрого добавления (scope "inbox" или "full").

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
  const clipper =
    (origin?.startsWith("chrome-extension://") ?? false) &&
    (request.headers.get("Authorization") ?? "").startsWith("Bearer mwt_") &&
    ((url.pathname === "/api/v1/inbox" && request.method === "POST") ||
     (url.pathname === "/api/v1/clipper/targets" && request.method === "GET"))
  const extension = clipper || (origin?.startsWith("chrome-extension://") ?? false) &&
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
  // 1.0.29 QR-сопряжение: заявка и получение пакета — по одноразовому
  // коду/секрету, без токена (новое устройство ещё не доверенное).
  // Создание, статус, подтверждение и отмена — ниже, только full.
  if (url.pathname === "/api/v1/pairing/claim" && request.method === "POST") {
    return claimPairing(request, env)
  }
  if (url.pathname === "/api/v1/pairing/result" && request.method === "POST") {
    return pairingResult(request, env)
  }

  // Главный ключ или токен доверенного устройства. Токен области
  // inbox пускает только в приём вырезок, токен виджета — в приём
  // команд через inbox и чтение своего фида, больше никуда.
  // 1.0.15 (H3): admin — только главный ключ; full-токен устройства
  // синхронизируется как раньше, но админ-операции ему закрыты.
  const access: Access | null = await authorized(request, env)
    ? { scope: "full", deviceId: null, admin: true }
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
    (access.scope === "inbox" &&
      url.pathname === "/api/v1/clipper/targets" && request.method === "GET") ||
    (url.pathname === "/api/v1/inbox" && request.method === "POST") ||
    (access.scope === "widget" &&
      url.pathname === "/api/v1/widget/tasks" &&
      request.method === "GET")
  if (access.scope !== "full" && !limitedAllowed) {
    return failure(403, "SCOPE_DENIED", "Этому доступу действие запрещено.")
  }

  if (url.pathname === "/api/v1/clipper/targets" &&
      (request.method === "GET" || request.method === "PUT")) {
    return clipperTargets(request, env)
  }
  if (
    url.pathname === "/api/v1/widget/token" &&
    (request.method === "POST" || request.method === "DELETE")
  ) {
    // Перевыпуск/отзыв токена виджета — только главный ключ:
    // созданный доступ не должен переживать отзыв устройства.
    return adminOnly(access) ?? widgetToken(request, env)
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
  // 1.0 внешний контур. 1.0.15 (H3): выпуск и отзыв — только
  // главный ключ (доступы пережили бы отзыв выпустившего
  // устройства); список full-токену виден как раньше.
  if (url.pathname === "/api/v1/public" && request.method === "POST")
    return adminOnly(access) ?? createPublicSnapshot(request, env)
  if (url.pathname === "/api/v1/public" && request.method === "GET")
    return listPublicSnapshots(env)
  if (url.pathname.startsWith("/api/v1/public/") &&
      request.method === "DELETE")
    return adminOnly(access) ?? deletePublicSnapshot(
      env, decodeURIComponent(url.pathname.slice(15)))
  if (url.pathname === "/api/v1/ai/grants" && request.method === "POST")
    return adminOnly(access) ?? createAiGrant(request, env)
  if (url.pathname === "/api/v1/ai/grants" && request.method === "GET")
    return listAiGrants(env)
  if (url.pathname.startsWith("/api/v1/ai/grants/") &&
      request.method === "DELETE")
    return adminOnly(access) ?? deleteAiGrant(
      env, decodeURIComponent(url.pathname.slice(18)))
  if (url.pathname === "/api/v1/inbox" && request.method === "POST")
    return addInboxItem(request, env, access)
  if (url.pathname === "/api/v1/inbox" && request.method === "GET")
    return listInboxItems(env, url)
  if (url.pathname === "/api/v1/inbox/ack" && request.method === "POST")
    return ackInboxItems(request, env)

  if (url.pathname === "/api/v1/devices/trust" && request.method === "POST")
    return trustDevice(request, env, access)

  if (url.pathname === "/api/v1/pairing" && request.method === "POST")
    return createPairing(request, env, access)
  if (url.pathname === "/api/v1/pairing/status" && request.method === "GET")
    return pairingStatus(request, env, access)
  if (url.pathname === "/api/v1/pairing/approve" && request.method === "POST")
    return approvePairing(request, env, access)
  if (url.pathname === "/api/v1/pairing/cancel" && request.method === "POST")
    return cancelPairing(request, env, access)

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
  if (url.pathname === "/api/v1/access" && request.method === "GET")
    return json({ ok: true, admin: access.admin, scope: access.scope })
  if (url.pathname === "/api/v1/head2" && request.method === "GET")
    return getHead2(env)
  if (url.pathname === "/api/v1/signal/ticket" &&
      request.method === "POST")
    return signalTicket(env)
  if (url.pathname === "/api/v1/publish" && request.method === "POST")
    return publishHead(request, env, access, false, ctx)
  if (url.pathname === "/api/v1/rekey" && request.method === "POST")
    return publishHead(request, env, access, true, ctx)
  if (url.pathname === "/api/v1/objects" && request.method === "GET")
    return listObjects(env)
  if (url.pathname === "/api/v1/restore-points" && request.method === "GET")
    return listRestorePoints(env)
  if (url.pathname === "/api/v1/cleanup" && request.method === "POST")
    // 1.0.28 (К1): уборка мусора — только главный ключ. Токен
    // устройства мог стереть живые заметки одним списком ID.
    return adminOnly(access) ?? cleanupObjects(request, env, access)
  if (url.pathname === "/api/v1/devices" && request.method === "POST")
    return registerDevice(request, env, access)
  if (url.pathname === "/api/v1/devices" && request.method === "GET")
    return listDevices(env)
  if (url.pathname.startsWith("/api/v1/devices/") &&
      request.method === "DELETE")
    return deleteDevice(
      env, decodeURIComponent(url.pathname.slice(16)), access)
  if (url.pathname === "/api/v1/objects/exists" && request.method === "POST")
    return checkObjectsExist(request, env)
  if (url.pathname === "/api/v1/backends/test" && request.method === "POST")
    return testBackendConnection(env)
  if (url.pathname.startsWith("/api/v1/objects/")) {
    const id = decodeURIComponent(url.pathname.slice(16))
    if (request.method === "PUT") return putObject(request, env, id, ctx, access)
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
    return saveVault(request, env, access)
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
