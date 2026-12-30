// Устройства, состояние хранилищ и зеркало Koofr. Выделено из
// index.ts в 1.0.3 механически.
import { issueDeviceToken, revokeDeviceTokens } from "./access.js"
import { createBlobStore } from "./blobstore.js"
import type { Access, Bytes, Env } from "./env.js"
import {
  OBJECT_ID, UUID_PATTERN, adminOnly, failure, json, sha256, store
} from "./shared.js"

// Устройства (0.3.0, Huginn): только реестр имён и last_seen.
// Доступ по-прежнему даёт общий серверный ключ; удаление записи
// доступ не отзывает, о чём честно сказано в интерфейсе.
export async function registerDevice(
  request: Request, env: Env, access: Access
): Promise<Response> {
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
  // 1.0.15 (H3): доверенное устройство регистрирует только само
  // себя (имя/last_seen, клиент делает это автоматически); чужие
  // записи реестра устройств правит только главный ключ.
  if (!access.admin && id !== access.deviceId) return adminOnly(access)!

  const now = Date.now()
  await env.DB.prepare(
    "INSERT INTO devices (id, name, created, last_seen) " +
    "VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET " +
    "name = excluded.name, last_seen = excluded.last_seen"
  ).bind(id, name.trim(), now, now).run()

  return json({ ok: true })
}

export async function listDevices(env: Env): Promise<Response> {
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

export async function deleteDevice(
  env: Env, id: string, access: Access
): Promise<Response> {
  if (!UUID_PATTERN.test(id || ""))
    return failure(400, "INVALID_DEVICE", "Некорректный ID устройства.")
  // 1.0.15 (H3): отзыв чужого устройства — только главный ключ.
  // Само себя устройство удаляет как раньше: «выйти/забыть это
  // устройство» на доверенном устройстве отзывает его токен.
  if (!access.admin && id !== access.deviceId) return adminOnly(access)!

  // Сначала токены: устройство теряет доступ немедленно.
  await revokeDeviceTokens(env, id)
  await env.DB.prepare(
    "DELETE FROM devices WHERE id = ?"
  ).bind(id).run()

  return json({ ok: true })
}

// Выдача токена доверенному устройству или расширению. Вызывается
// только с полным доступом: токен нельзя получить из другого токена
// ограниченной области. 1.0.6: устройство с full-токеном не выпускает
// full-токен другому устройству — иначе отзыв первого обходится
// заранее выпущенным вторым; full другому — только главный ключ
// (или QR-сопряжение). 1.0.36: inbox-токен (клиппер/API, только
// добавление) доверенное устройство выпускает само — клиент перед
// этим проверяет мастер-пароль локально, как при QR-сопряжении
// (сервер пароль не видит и проверить не может), а токен пишется
// с issued_by_device_id и отзывается вместе с выпустившим
// устройством, поэтому отзыв не обходится. Раньше inbox другому
// UUID выпускал только главный ключ, но после входа с «запомнить
// устройство» сессия всегда идёт токеном устройства и главный ключ
// ввести было негде — клиппер подключить было невозможно.
// Самообновление сохранено: «запомнить устройство» после полного
// входа и перевыпуск себе после ротации на доверенном устройстве.
const MAX_INBOX_PER_ISSUER = 10
export async function trustDevice(
  request: Request, env: Env, access: Access
): Promise<Response> {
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
  const self = !access.admin && id === access.deviceId
  const inboxByDevice = !access.admin && !self && scope === "inbox" &&
    access.scope === "full" && access.deviceId !== null
  if (!access.admin && !self && !inboxByDevice)
    return adminOnly(access)!
  if (inboxByDevice) {
    // Нельзя перевыпустить inbox-токен поверх существующего
    // доверенного устройства: его ID виден в списке устройств, а
    // клиппер всегда приходит со свежим UUID.
    const existingFull = await env.DB.prepare(
      "SELECT token_hash FROM device_tokens " +
      "WHERE device_id = ? AND scope = 'full' AND expires_at > ?"
    ).bind(id, Date.now()).first().catch(() => null)
    if (existingFull) {
      return failure(409, "DEVICE_EXISTS",
        "Это устройство уже доверенное. Для расширения создаётся " +
        "отдельный токен — повторите подключение.")
    }
    const issuedCount = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM device_tokens " +
      "WHERE issued_by_device_id = ? AND scope = 'inbox' " +
      "AND expires_at > ?"
    ).bind(access.deviceId, Date.now())
      .first<{ n: number }>().catch(() => null)
    if (Number(issuedCount?.n ?? 0) >= MAX_INBOX_PER_ISSUER) {
      return failure(429, "INBOX_TOKEN_LIMIT",
        "С этого устройства выпущено слишком много токенов " +
        "расширений. Отзовите лишние в списке устройств ниже.")
    }
  }
  const issued = await issueDeviceToken(env, {
    deviceId: id!, name: name.trim(), scope,
    issuedByDeviceId: inboxByDevice ? access.deviceId : null
  })
  return json({ ok: true, token: issued.token, expiresAt: issued.expiresAt })
}

// Состояние хранилищ: что подключено (без доступов и адресов).
export function backendsInfo(env: Env): Response {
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

export async function mirrorRegistry(url: URL, env: Env): Promise<Response> {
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

export async function mirrorList(url: URL, env: Env): Promise<Response> {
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
export async function syncMirror(request: Request, env: Env): Promise<Response> {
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

