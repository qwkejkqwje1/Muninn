// Sealed inbox и виджет задач Pogodel. Выделено из index.ts в
// 1.0.3 механически.
import {
  getWidgetFeed, issueWidgetToken, putWidgetFeed, revokeWidgetToken
} from "./access.js"
import type { Access, Env } from "./env.js"
import { BASE64_PATTERN, UUID_PATTERN, failure, json } from "./shared.js"

// Записи лежат в очереди D1 только до открытия Muninn: приложение
// шифрует их локально (AES-256-GCM) в основное хранилище и удаляет
// из очереди через POST /api/v1/inbox/ack.
const INBOX_MAX_ITEMS = 200
// Лимиты в байтах UTF-8. Команда виджета может нести сжатую
// картинку, поэтому её предел выше предела вырезки.
const INBOX_MAX_SEALED_BYTES = 900_000
const INBOX_MAX_WIDGET_BYTES = 900_000
const INBOX_MAX_REQUEST_BYTES = 1_000_000
// D1 принимает не больше 100 параметров в запросе.
const INBOX_ACK_CHUNK = 100

// Открытый текст в D1 не принимается: только два зашифрованных
// конверта. Проверяется весь формат, а не один префикс.
const B64 = "[A-Za-z0-9+/]+={0,2}"
const SEALED_BODY = new RegExp(`^MUNINN-SEALED-V1:${B64}:${B64}:${B64}$`)
const WIDGET_BODY = new RegExp(`^MUNINN-WIDGET-V1:${B64}$`)

export async function addInboxItem(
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

export async function listInboxItems(
  env: Env, url?: URL
): Promise<Response> {
  // 1.0.28 (В2): нерасшифрованные записи не копятся вечно — TTL 30 дней.
  await env.DB.prepare(
    "DELETE FROM inbox_items WHERE created_at < ?"
  ).bind(Date.now() - 30 * 86400000).run().catch(() => {})
  // 1.0.30: курсор (created_at, id) — отложенная первая страница
  // не блокирует вторую.
  const afterCreated = Number(url?.searchParams.get("afterCreated") ?? 0)
  const afterId = url?.searchParams.get("afterId") ?? ""
  const { results } = await env.DB.prepare(
    "SELECT id, device_id, kind, title, body, folder, tags, created_at " +
    "FROM inbox_items WHERE created_at > ? OR " +
    "(created_at = ? AND id > ?) " +
    "ORDER BY created_at ASC, id ASC LIMIT 200"
  ).bind(
    Number.isFinite(afterCreated) ? afterCreated : 0,
    Number.isFinite(afterCreated) ? afterCreated : 0, afterId
  ).all<{
    id: string; device_id: string | null; kind: string; title: string
    body: string; folder: string; tags: string; created_at: number
  }>()

  // 1.0.28 (В1): ответ ограничен по байтам — 200 записей по 900 КБ
  // давали 180 МБ при лимите Worker 128 МБ. Остаток заберёт
  // следующий опрос после ack.
  const page: typeof results = []
  let pageBytes = 0
  for (const row of results ?? []) {
    const size = (row.body?.length ?? 0) + (row.title?.length ?? 0) + 256
    if (page.length && pageBytes + size > 8 * 1024 * 1024) break
    page.push(row); pageBytes += size
  }
  return json({
    ok: true,
    hasMore: page.length < (results ?? []).length,
    nextCursor: page.length ? {
      afterCreated: page[page.length - 1].created_at,
      afterId: page[page.length - 1].id
    } : null,
    items: page.map(row => {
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

export async function ackInboxItems(request: Request, env: Env): Promise<Response> {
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

export async function widgetToken(request: Request, env: Env): Promise<Response> {
  if (request.method === "POST") {
    const issued = await issueWidgetToken(env)
    return json({ ok: true, token: issued.token, expiresAt: issued.expiresAt })
  }
  await revokeWidgetToken(env)
  return json({ ok: true })
}

export async function widgetTasks(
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
