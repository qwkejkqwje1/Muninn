import { logDiag } from "./diag-log"
import { countWrite, noteCloudError } from "./quota"
import { getCachedObject, putCachedObject } from "./object-cache"
import type { Envelope } from "./crypto"
import type { MirrorCopyResult, MirrorObject } from "./mirror"

export type CloudStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "saving"
  | "saved"
  | "offline"
  | "conflict"
  | "error"

export class CloudError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number
  ) {
    super(message)

    this.name = "CloudError"
  }
}

let accessToken: string | null = null

// Токен, которому сервер уже ответил 401 (устройство отозвали или
// ключ неверен): с ним в сеть больше не ходим, иначе отозванное
// устройство опросом каждые 10 с доводит весь IP до 429 (1.0.2).
// Новый токен (переподключение) блокировку снимает.
let revokedToken: string | null = null

export const ACCESS_REVOKED_MESSAGE =
  "Доступ этого устройства отозван или ключ сервера неверен. " +
  "Синхронизация остановлена, локальные заметки на месте. " +
  "Подключите устройство заново в настройках."

function assertAccess(): string {
  if (!accessToken) {
    throw new CloudError("Сервер не подключён.", "NO_ACCESS", 401)
  }
  if (accessToken === revokedToken) {
    throw new CloudError(ACCESS_REVOKED_MESSAGE, "ACCESS_REVOKED", 401)
  }
  return accessToken
}

// 1.0.6: подписка на отзыв доступа во время работы. Приложение
// по ней закрывает открытую сессию (clearTrust + кэши + reload),
// а не оставляет расшифрованное хранилище висеть. Колбэк, а не
// прямой импорт trust: trust.ts импортирует этот модуль.
const revokedListeners = new Set<() => void>()

// 1.0.7: отзыв уже случился, приложение закрывается. Флаг читает
// useLeaveGuard: beforeunload открытого редактора не должен
// блокировать перезагрузку при отзыве — при «Отмене» оставалась
// скрытая вкладка с расшифрованными данными в памяти (аудит 1.0.6).
// disconnectCloud флаг НЕ сбрасывает (App вызывает его перед
// reload); сброс — при подключении новым токеном.
let revokedClosing = false

export function isAccessRevokedClosing(): boolean {
  return revokedClosing
}

export function onAccessRevoked(listener: () => void) {
  revokedListeners.add(listener)
  return () => {
    revokedListeners.delete(listener)
  }
}

function noteAuthFailure(status: number): boolean {
  if (status !== 401 || !accessToken) return false
  const transition = revokedToken !== accessToken
  revokedToken = accessToken
  if (transition) revokedClosing = true
  setCloudStatus("error")
  if (transition) {
    for (const listener of revokedListeners) {
      try { listener() } catch { /* закрытие не должно падать */ }
    }
  }
  return true
}

let cloudStatus: CloudStatus = "disconnected"

const listeners = new Set<
  (status: CloudStatus) => void
>()

export function setCloudStatus(
  status: CloudStatus
) {
  cloudStatus = status

  for (const listener of listeners) {
    listener(status)
  }
}

export function getCloudStatus() {
  return cloudStatus
}

export function subscribeCloudStatus(
  listener: (status: CloudStatus) => void
) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function disconnectCloud() {
  accessToken = null
  revokedToken = null

  setCloudStatus("disconnected")
}

export function hasCloudAccess() {
  return accessToken !== null
}

// Для мгновенного старта доверенного устройства из локального
// зашифрованного снимка: токен подставляется сразу, а фоновая
// сверка с сервером идёт без блокировки экрана.
export function primeCloudToken(token: string) {
  accessToken = token.trim()
  if (accessToken !== revokedToken) {
    revokedToken = null
    revokedClosing = false
  }
  setCloudStatus("connecting")
}

async function request<T>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const token = assertAccess()

  const headers = new Headers(init.headers)

  headers.set(
    "Authorization",
    "Bearer " + token
  )

  headers.set(
    "Accept",
    "application/json"
  )

  const controller = new AbortController()

  const timeout = window.setTimeout(
    () => controller.abort(),
    60000
  )

  try {
    const response = await fetch(path, {
      ...init,
      headers,

      mode: "same-origin",

      credentials: "omit",

      redirect: "error",

      cache: "no-store",

      referrerPolicy: "no-referrer",

      signal: controller.signal
    })

    let result: unknown

    try {
      result = await response.json()
    } catch {
      throw new CloudError(
        "Сервер вернул некорректный ответ.",
        "INVALID_RESPONSE",
        response.status
      )
    }

    if (!response.ok) {
      const error = result as {
        message?: string
        code?: string
      }

      if (response.status === 409) {
        setCloudStatus("conflict")
      } else {
        setCloudStatus("error")
      }

      noteCloudError(error.code || "", error.message || "")
      logDiag("error",
        (init.method || "GET") + " " + path + " -> " +
        response.status + " " + (error.code || "UNKNOWN") +
        ": " + (error.message || "Ошибка Cloud API."))
      if (noteAuthFailure(response.status)) {
        throw new CloudError(
          ACCESS_REVOKED_MESSAGE, "ACCESS_REVOKED", 401)
      }
      throw new CloudError(
        error.message || "Ошибка Cloud API.",
        error.code || "UNKNOWN",
        response.status
      )
    }

    return result as T
  } catch (error) {
    if (error instanceof CloudError) {
      throw error
    }

    setCloudStatus(
      navigator.onLine ? "error" : "offline"
    )

    throw new CloudError(
      "Нет подтверждения от облака. " +
      "Не закрывайте приложение до проверки сохранения.",

      "NETWORK_ERROR",

      0
    )
  } finally {
    window.clearTimeout(timeout)
  }
}

export interface CloudHead {
  exists: boolean
  snapshotId: string | null
  revision: number | null
  savedAt: number | null
}

export async function connectCloud(
  token: string
): Promise<CloudHead> {
  accessToken = token.trim()
  if (accessToken !== revokedToken) {
    revokedToken = null
    revokedClosing = false
  }

  setCloudStatus("connecting")

  try {
    const head = await request<CloudHead>(
      "/api/v1/head"
    )

    setCloudStatus("connected")

    return head
  } catch (error) {
    accessToken = null
    revokedToken = null

    setCloudStatus("error")

    throw error
  }
}

export interface CloudStorageStats {
  provider: string
  activeBytes: number
  historyBytes: number
  accountedBytes: number
  objectCount: number
  notesBytes?: number
  notesCount?: number
  attachmentsBytes?: number
  attachmentsCount?: number
  appBudgetBytes: number | null
  measuredAt: number
}

export async function getStorageStats(): Promise<CloudStorageStats> {
  const data = await request<{ ok: boolean; stats: CloudStorageStats }>(
    "/api/v1/storage"
  )
  return data.stats
}

export interface Head2 {
  exists: boolean
  manifestId: string | null
  generation: number | null
  savedAt: number | null
  // 1.0.9: хэш текущего заголовка на сервере; старый воркер не шлёт.
  headerSha256?: string | null
}

// 1.0.19 (E): главный ключ или токен устройства. Нужен, чтобы
// запретить отзыв всех доступов до дорогой ротации, а не после.
export async function checkAdminAccess(): Promise<boolean> {
  try {
    const reply = await request<{ admin?: boolean }>("/api/v1/access")
    return reply.admin === true
  } catch {
    return false
  }
}

export async function getHead2(): Promise<Head2> {
  return request<Head2>("/api/v1/head2")
}

export async function publishHead(
  expectedManifestId: string | null,
  manifestId: string,
  generation: number
): Promise<void> {
  setCloudStatus("saving")
  await request("/api/v1/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedManifestId, manifestId, generation })
  })
  setCloudStatus("saved")
}

// Повтор сетевого сбоя: обрыв соединения, таймаут. Ответ сервера
// (любой статус) не повторяем — повтор не изменит 4xx/5xx, а при
// исчерпанной квоте только ускорит её расход. Как у download().
async function fetchWithRetry(
  path: string, init: RequestInit, retry = true
): Promise<Response> {
  const attempts = retry ? 3 : 1
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch(path, {
        ...init, signal: init.signal ?? AbortSignal.timeout(180_000),
        headers: init.headers as HeadersInit, mode: "same-origin",
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer"
      })
    } catch (error) {
      if (init.signal?.aborted || attempt >= attempts) throw error
      await new Promise(resolve => setTimeout(resolve, attempt * 400))
    }
  }
}

async function rawRequest(
  path: string, init: RequestInit, retry = true
): Promise<Response> {
  const token = assertAccess()
  const headers = new Headers(init.headers)
  headers.set("Authorization", "Bearer " + token)
  const response = await fetchWithRetry(path, { ...init, headers }, retry)
  if (!response.ok) {
    if (response.status === 409) setCloudStatus("conflict")
    // Показываем причину с сервера, а не голый статус: иначе
    // «не отправляется» невозможно диагностировать.
    let detail = ""
    let code = "OBJECT_ERROR"
    try {
      const data = await response.clone().json() as {
        error?: { message?: string }
        message?: string
        code?: string
      }
      detail = data.error?.message || data.message || ""
      code = data.code || code
    } catch { /* тело не JSON — обойдёмся статусом */ }
    noteCloudError(code, detail)
    if (noteAuthFailure(response.status)) {
      throw new CloudError(ACCESS_REVOKED_MESSAGE, "ACCESS_REVOKED", 401)
    }
    throw new CloudError(
      detail || "Ошибка Cloud API (" + response.status + ").",
      code, response.status)
  }
  return response
}

export async function putObject(
  id: string, kind: string, bytes: Uint8Array, dedup = false,
  // 1.0.6: CAS заголовка — хэш текущего header на сервере или
  // "none", если заголовка ещё нет. Сервер отклонит перезапись
  // при расхождении.
  expectedHeaderSha256?: string
): Promise<void> {
  setCloudStatus("saving")
  countWrite()
  await rawRequest("/api/v1/objects/" + encodeURIComponent(id), {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Muninn-Kind": kind,
      ...(dedup ? { "X-Muninn-Dedup": "1" } : {}),
      ...(expectedHeaderSha256
        ? { "X-Muninn-Expected-Header-Sha256": expectedHeaderSha256 }
        : {})
    },
    body: bytes as BodyInit
  })
}

async function existsBatch(
  unique: string[], present: Set<string>
): Promise<void> {
  const BATCH = 500
  for (let i = 0; i < unique.length; i += BATCH) {
    // Воркер проверяет хранилище порциями: что не успел, отдаёт в
    // remaining. Старый воркер этого поля не присылает.
    let pending = unique.slice(i, i + BATCH)
    while (pending.length) {
      const res = await request<{ present: string[]; remaining?: string[] }>(
        "/api/v1/objects/exists",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: pending })
        }
      )
      for (const id of res.present ?? []) present.add(id)
      const rest = res.remaining ?? []
      // Без продвижения не зацикливаемся: остаток вызывающий считает
      // отсутствующим и перезаливает (или останавливает публикацию).
      if (rest.length >= pending.length) break
      pending = rest
    }
  }
}

// Предпроверка перед заливкой: сбой проверки не страшен, лишнее
// просто перезальётся. Поэтому ошибка глотается и возвращается то,
// что успело подтвердиться.
export async function checkObjectsExist(
  ids: readonly string[]
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const present = new Set<string>()
  if (!unique.length) return present
  try {
    await existsBatch(unique, present)
  } catch {
    // Старый воркер без /exists — безопасно продолжаем без предпроверки.
  }
  return present
}

// 1.0.15: проверка referenced-объектов перед publish. Здесь ошибка
// проверки НЕ равна «объектов нет»: она пробрасывается, и вызывающий
// сам решает — старый воркер без /exists (404) пропускает публикацию
// без проверки, а сбой сети/сервера публикацию останавливает, а не
// публикует ссылки в никуда. Id, не попавшие в present, отсутствуют
// или не дождались проверки (remaining без продвижения).
export async function checkObjectsExistStrict(
  ids: readonly string[]
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const present = new Set<string>()
  if (unique.length) await existsBatch(unique, present)
  return present
}

// Не больше 12 скачиваний одновременно.
let active = 0
const waiting: (() => void)[] = []

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= 12) await new Promise<void>(r => waiting.push(r))
  else active++
  try {
    return await task()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else active--
  }
}

async function download(path: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    try {
      // Свои повторы ниже: rawRequest без внутреннего повтора.
      const response = await rawRequest(path, {
        method: "GET", signal: AbortSignal.timeout(60000)
      }, false)
      return new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      const status = error instanceof CloudError ? error.status : 0
      if (status > 0 && status < 500) throw error
      if (attempt >= 3) {
        if (error instanceof CloudError) throw error
        throw new CloudError("Нет связи с облаком.", "NETWORK_ERROR", 0)
      }
      await new Promise(r => setTimeout(r, attempt * 500))
    }
  }
}

// Объекты, кроме заголовка, неизменяемы: берём из локального кэша шифротекста.
export async function getObject(id: string): Promise<Uint8Array> {
  const immutable = id !== "header"
  // Кэш доступен и без сети: это шифротекст, без ключа он бесполезен,
  // а при выходе очищается.
  if (immutable) {
    const cached = await getCachedObject(id)
    if (cached) return cached
  }
  const bytes = await limited(() =>
    download("/api/v1/objects/" + encodeURIComponent(id)))
  if (immutable) void putCachedObject(id, bytes)
  return bytes
}

// Старый воркер ответит 404 и ничего не изменит.
export async function publishRekey(
  expectedManifestId: string | null,
  manifestId: string,
  generation: number,
  header: Envelope,
  revokeAccess = false,
  // 1.0.9: CAS заголовка — хэш, который сессия видела при загрузке.
  expectedHeaderSha256?: string
): Promise<{ revokeFailed?: boolean } | void> {
  const result = await request<{ revokeFailed?: boolean }>("/api/v1/rekey", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedManifestId, manifestId, generation,
      header: JSON.stringify(header),
      ...(revokeAccess ? { revokeAccess: true } : {}),
      ...(expectedHeaderSha256 ? { expectedHeaderSha256 } : {})
    })
  })
  setCloudStatus("saved")
  return result
}

export interface ObjectMeta {
  id: string
  kind: string
  size: number
  created: number
}

export async function listObjects(): Promise<{
  objects: ObjectMeta[]
  totalBytes: number
}> {
  const data = await request<{
    ok: boolean
    objects: ObjectMeta[]
    totalBytes: number
  }>("/api/v1/objects")

  if (!Array.isArray(data.objects)) {
    throw new CloudError(
      "Сервер вернул некорректный список объектов.",
      "INVALID_RESPONSE",
      500
    )
  }

  return {
    objects: data.objects,
    totalBytes: data.totalBytes
  }
}

export interface RestorePointRecord {
  manifestId: string
  publishedAt: number
  generation?: number
  size?: number
  current?: boolean
}

// 1.0.31: точки восстановления (дневные манифесты за 30 дней).
export async function requestRestorePoints(): Promise<RestorePointRecord[]> {
  const data = await request<{ ok: boolean; points: RestorePointRecord[] }>(
    "/api/v1/restore-points")
  if (!Array.isArray(data.points)) {
    throw new CloudError(
      "Сервер вернул некорректный список точек восстановления.",
      "INVALID_RESPONSE", 500)
  }
  return data.points
}

export interface CleanupResult {
  deleted: number
  skipped: number
  failed?: number
  freedBytes: number
}

export async function cleanupObjects(
  deleteIds: string[],
  generation: number
): Promise<CleanupResult> {
  return request<CleanupResult>("/api/v1/cleanup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deleteIds, generation })
  })
}

export interface DeviceRecord {
  id: string
  name: string
  created: number
  lastSeen: number
  // Область токена: "full" — доверенное устройство, "inbox" —
  // расширение браузера, null — токена нет (устройство со старым
  // общим ключом).
  access?: "full" | "inbox" | null
  scopes?: ("full" | "inbox")[]
}

export async function registerDevice(
  id: string,
  name: string
): Promise<void> {
  await request("/api/v1/devices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name })
  })
}

export async function listDevices(): Promise<DeviceRecord[]> {
  const data = await request<{
    ok: boolean
    devices: DeviceRecord[]
  }>("/api/v1/devices")

  if (!Array.isArray(data.devices)) {
    throw new CloudError(
      "Сервер вернул некорректный список устройств.",
      "INVALID_RESPONSE",
      500
    )
  }

  return data.devices
}

export async function deleteDevice(id: string): Promise<void> {
  await request("/api/v1/devices/" + encodeURIComponent(id), {
    method: "DELETE"
  })
}

export interface BackendsInfo {
  primary: string
  bulk: string | null
  mirror: string | null
}

export async function getBackends(): Promise<BackendsInfo> {
  const data = await request<{ ok: boolean; backends: BackendsInfo }>(
    "/api/v1/backends"
  )
  return data.backends
}

export interface InboxItem {
  id: string
  deviceId: string | null
  mode: "note" | "task" | "checklist"
  title: string
  body: string
  folder: string
  tags: string[]
  createdAt: number
}

// Запись очереди, которую это устройство не смогло расшифровать
// (нет ключа или ключ не тот): она остаётся на сервере, занимает
// место в очереди из 200 и видна владельцу в настройках, где её
// можно скачать как есть (шифротекст) или удалить через ack.
export interface StuckInboxItem {
  id: string
  mode: InboxItem["mode"]
  body: string
  createdAt: number
  reason: "no-key" | "undecryptable" |
    "widget-no-key" | "widget-undecryptable"
}

export async function fetchInbox(): Promise<InboxItem[]> {
  // 1.0.30: идём по страницам курсором до конца, дубли по id
  // отбрасываем. Отложенные записи первой страницы не блокируют
  // вторую: клиент видит всю очередь за один опрос.
  const all: InboxItem[] = []
  const seen = new Set<string>()
  let cursor: { afterCreated: number; afterId: string } | null = null
  for (let page = 0; page < 50; page++) {
    const query: string = cursor
      ? "?afterCreated=" + cursor.afterCreated +
        "&afterId=" + encodeURIComponent(cursor.afterId)
      : ""
    const data: {
      ok: boolean; items: InboxItem[]; hasMore?: boolean
      nextCursor?: { afterCreated: number; afterId: string } | null
    } = await request<{
      ok: boolean; items: InboxItem[]; hasMore?: boolean
      nextCursor?: { afterCreated: number; afterId: string } | null
    }>("/api/v1/inbox" + query)
    const items = Array.isArray(data.items) ? data.items : []
    for (const item of items)
      if (!seen.has(item.id)) { seen.add(item.id); all.push(item) }
    if (!data.hasMore || !data.nextCursor || !items.length) break
    cursor = data.nextCursor
  }
  return all
}

export async function ackInbox(ids: string[]): Promise<number> {
  if (!ids.length) return 0
  const data = await request<{ ok: boolean; deleted: number }>(
    "/api/v1/inbox/ack",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids })
    }
  )
  return Number(data.deleted ?? 0)
}

// Виджет задач Pogodel (0.6.43): токен mwt_… выпускается и
// отзывается только полным доступом, фид публикуется полным
// доступом, а читает его только токен виджета.
export async function issueWidgetToken():
  Promise<{ token: string; expiresAt: number }> {
  const data = await request<{
    ok: boolean
    token: string
    expiresAt: number
  }>("/api/v1/widget/token", { method: "POST" })
  if (typeof data.token !== "string" || !data.token.startsWith("mwt_")) {
    throw new CloudError(
      "Сервер вернул некорректный токен виджета.",
      "INVALID_RESPONSE",
      500
    )
  }
  return { token: data.token, expiresAt: data.expiresAt }
}

export async function revokeWidgetToken(): Promise<void> {
  await request("/api/v1/widget/token", { method: "DELETE" })
}

export interface WidgetFeedEnvelope {
  v: 1
  generation: number
  updatedAt: number
  payload: string
}

// Фоновая публикация: сбой не должен перекрашивать индикатор
// синхронизации в ошибку, поэтому мимо request().
export async function putWidgetFeed(
  feed: WidgetFeedEnvelope
): Promise<void> {
  await rawRequest("/api/v1/widget/tasks", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(feed)
  })
}

export async function issueApiKey(
  name: string
): Promise<{ id: string; token: string; expiresAt: number }> {
  const id = crypto.randomUUID()
  const data = await request<{
    ok: boolean
    token: string
    expiresAt: number
  }>("/api/v1/devices/trust", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name: name.trim(), scope: "inbox" })
  })
  return { id, token: data.token, expiresAt: data.expiresAt }
}

export interface BackendTestResult {
  ok: boolean
  provider: string
  endpoint?: string
  status: number
  latencyMs: number
  message: string
}

export async function testBackendConnection(): Promise<BackendTestResult> {
  return request<BackendTestResult>("/api/v1/backends/test", {
    method: "POST"
  })
}

export async function getMirrorRegistry(
  after: string | null
): Promise<{ rows: MirrorObject[]; next: string | null }> {
  return request("/api/v1/mirror/registry" +
    (after ? "?after=" + encodeURIComponent(after) : ""))
}

// Список файлов зеркала приходит XML как есть, мимо request().
export async function getMirrorListPage(
  token: string | null
): Promise<{ provider: string; xml: string }> {
  const access = assertAccess()
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), 90000)
  try {
    const response = await fetch("/api/v1/mirror/list" +
      (token ? "?token=" + encodeURIComponent(token) : ""), {
      headers: { Authorization: "Bearer " + access },
      mode: "same-origin", credentials: "omit", redirect: "error",
      cache: "no-store", referrerPolicy: "no-referrer",
      signal: controller.signal
    })
    if (!response.ok) {
      const error = await response.json().catch(() => null) as
        { code?: string; message?: string } | null
      if (noteAuthFailure(response.status)) {
        throw new CloudError(ACCESS_REVOKED_MESSAGE, "ACCESS_REVOKED", 401)
      }
      throw new CloudError(
        error?.message || "Зеркало не отдало список.",
        error?.code || "UNKNOWN", response.status)
    }
    return {
      provider: response.headers.get("X-Muninn-List") || "webdav",
      xml: await response.text()
    }
  } catch (error) {
    if (error instanceof CloudError) throw error
    throw new CloudError(
      "Список зеркала не получен: нет связи или слишком долго.",
      "NETWORK_ERROR", 0)
  } finally {
    window.clearTimeout(timeout)
  }
}

export async function copyToMirror(
  items: { id: string; replace?: boolean }[]
): Promise<MirrorCopyResult> {
  return request<MirrorCopyResult>("/api/v1/mirror/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items })
  })
}

export function currentAccessToken(): string | null {
  return accessToken
}

export async function requestTrust(
  id: string,
  name: string,
  scope: "full" | "inbox"
): Promise<{ token: string; expiresAt: number }> {
  const data = await request<{
    ok: boolean
    token: string
    expiresAt: number
  }>("/api/v1/devices/trust", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name, scope })
  })

  if (typeof data.token !== "string" || !data.token.startsWith("mdt_")) {
    throw new CloudError(
      "Сервер вернул некорректный токен.",
      "INVALID_RESPONSE",
      500
    )
  }

  return { token: data.token, expiresAt: data.expiresAt }
}

// Мимо локального кэша: для проверки того, что реально лежит в облаке.
export function getObjectFresh(id: string): Promise<Uint8Array> {
  return limited(() => download("/api/v1/objects/" + encodeURIComponent(id)))
}

export async function getUsage(): Promise<{ store: string; writes: number }[]> {
  const data = await request<{ usage: { store: string; writes: number }[] }>(
    "/api/v1/usage"
  )
  return data.usage ?? []
}

export const currentCloudToken = () => accessToken

// 1.0 внешний контур. На сервер уходят только шифротексты и хэш
// AI-токена: ключи снимка и пакета остаются на клиенте.
export interface PublicSnapshotMeta {
  id: string
  createdAt: number
  expiresAt: number
  bytes: number
}

export async function createPublicSnapshot(
  id: string, payload: string, expiresAt: number
): Promise<void> {
  await request("/api/v1/public", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, payload, expiresAt })
  })
}

export async function listPublicSnapshots(): Promise<PublicSnapshotMeta[]> {
  const data = await request<{ snapshots: PublicSnapshotMeta[] }>(
    "/api/v1/public")
  return data.snapshots ?? []
}

export async function deletePublicSnapshot(id: string): Promise<void> {
  await request("/api/v1/public/" + encodeURIComponent(id),
    { method: "DELETE" })
}

export interface AiGrantMeta {
  id: string
  noteCount: number
  createdAt: number
  expiresAt: number
  lastReadAt: number | null
}

export interface AiJournalEntry {
  grantId: string
  event: string
  at: number
}

export async function createAiGrant(input: {
  id: string
  tokenHash: string
  payload: string
  noteCount: number
  expiresAt: number
}): Promise<void> {
  await request("/api/v1/ai/grants", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input)
  })
}

export async function listAiGrants(): Promise<{
  grants: AiGrantMeta[]
  journal: AiJournalEntry[]
}> {
  const data = await request<{
    grants: AiGrantMeta[]
    journal: AiJournalEntry[]
  }>("/api/v1/ai/grants")
  return { grants: data.grants ?? [], journal: data.journal ?? [] }
}

export async function deleteAiGrant(id: string): Promise<void> {
  await request("/api/v1/ai/grants/" + encodeURIComponent(id),
    { method: "DELETE" })
}

// 1.0.29 QR-сопряжение нового устройства. Создание/статус/подтверждение
// идут с полным доступом через request(); заявка и получение пакета —
// без токена, по одноразовому коду и секрету получения.
export interface PairingCreated {
  id: string
  code: string
  expiresAt: number
}

export interface PairingClaim {
  deviceId: string
  name: string
  publicKey: string
}

export interface PairingStatus {
  status: string
  vaultId: string
  expiresAt: number
  claim: PairingClaim | null
}

export async function createPairing(
  vaultId: string
): Promise<PairingCreated> {
  return request<PairingCreated>("/api/v1/pairing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ vaultId })
  })
}

export async function getPairingStatus(
  id: string
): Promise<PairingStatus> {
  return request<PairingStatus>(
    "/api/v1/pairing/status?id=" + encodeURIComponent(id))
}

export async function approvePairing(
  id: string, tokenHash: string, payload: string
): Promise<void> {
  await request("/api/v1/pairing/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, tokenHash, payload })
  })
}

export async function cancelPairing(id: string): Promise<void> {
  await request("/api/v1/pairing/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  })
}

async function pairingPublic<T>(
  path: string, body: unknown
): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(body),
      mode: "same-origin",
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(30000)
    })
  } catch {
    throw new CloudError(
      "Нет связи с сервером сопряжения.", "NETWORK_ERROR", 0)
  }
  const data = await response.json().catch(() => null) as
    (T & { message?: string; code?: string }) | null
  if (!response.ok) {
    throw new CloudError(
      data?.message || "Сопряжение не удалось (" + response.status + ").",
      data?.code || "PAIRING_ERROR", response.status)
  }
  return data as T
}

export async function claimPairing(body: {
  id: string
  code: string
  deviceId: string
  name: string
  publicKey: string
  claimSecretHash: string
}): Promise<{ status: string; vaultId: string; expiresAt: number }> {
  return pairingPublic("/api/v1/pairing/claim", body)
}

export async function getPairingResult(
  id: string, claimSecret: string
): Promise<{ status: string; expiresAt?: number; payload?: string }> {
  return pairingPublic("/api/v1/pairing/result", { id, claimSecret })
}

export async function putClipperTargets(payload: string): Promise<void> {
  await request<{ ok: boolean }>("/api/v1/clipper/targets", {
    method: "PUT", headers: { "Content-Type": "text/plain" }, body: payload
  })
}
