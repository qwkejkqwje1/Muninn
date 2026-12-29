// Точки восстановления (1.0.31): дневные манифесты за 30 дней плюс
// пять последних. Сервер хранит даты публикации и не удаляет сами
// манифесты точек, но зависимости манифеста (заметки, вложения,
// части, история) видит только клиент после расшифровки. Поэтому
// перед любой сборкой мусора клиент расшифровывает манифесты точек
// и добавляет все их ссылки в живой набор; не удалось прочитать
// точку — чистка не запускается (fail closed), а не удаляет вслепую.
import { getObject, listObjects, requestRestorePoints } from "./cloud-client"
import { decryptCachedBlob } from "./object-cache"
import { historyObjectIds } from "./history"
import {
  checkManifest, chunkedRootSchema, manifestPartSchema, manifestSchema
} from "./manifest-schema"
import { joinManifest } from "./manifest-chunks"
import {
  decodeManifestBytes, decryptObject, type Manifest
} from "./vault-v2-codec"

export interface RestorePoint {
  manifestId: string
  publishedAt: number
  generation?: number
  size?: number
  current?: boolean
}

export const RESTORE_POINT_DAYS = 30
export const RESTORE_POINT_RECENT = 5

// Выбор точек из списка манифестов: пять последних и по одному
// (последнему) на каждый день за 30 дней. Та же логика на сервере
// в pruneManifests/cleanup: расхождение ослабило бы гарантию.
export function selectRestorePoints<T extends {
  manifestId: string; publishedAt: number
}>(rows: T[], now = Date.now()): T[] {
  const sorted = [...rows].sort((a, b) => b.publishedAt - a.publishedAt)
  const keep = new Set<string>()
  const days = new Set<string>()
  const horizon = now - RESTORE_POINT_DAYS * 86400000
  sorted.forEach((row, index) => {
    if (index < RESTORE_POINT_RECENT) keep.add(row.manifestId)
    if (!Number.isFinite(row.publishedAt)) return
    const day = new Date(row.publishedAt).toISOString().slice(0, 10)
    if (row.publishedAt >= horizon && !days.has(day)) {
      days.add(day)
      keep.add(row.manifestId)
    }
  })
  return sorted.filter(row => keep.has(row.manifestId))
}

// Все объекты, без которых точка не восстановится: сам манифест,
// его части, заметки и их refs, вложения и миниатюры, история.
export function manifestReferencedIds(
  manifestId: string, manifest: Manifest, chunks: string[] = []
): Set<string> {
  const ids = new Set<string>(["header", manifestId, ...chunks])
  for (const note of manifest.notes ?? []) {
    ids.add(note.objectId)
    for (const ref of note.refs ?? []) ids.add(ref)
  }
  for (const ref of Object.values(manifest.attachments ?? {}))
    ids.add(ref.split(":")[0])
  for (const ref of Object.values(manifest.thumbs ?? {}))
    ids.add(ref.split(":")[0])
  for (const id of historyObjectIds(manifest.history)) ids.add(id)
  return ids
}

export async function fetchRestorePoints(): Promise<RestorePoint[]> {
  try {
    return await requestRestorePoints()
  } catch {
    // Старый воркер без /restore-points: точки выбираем из реестра
    // по created_at манифестов, как это делал prune до 1.0.31.
    const { objects } = await listObjects()
    return selectRestorePoints(objects
      .filter(o => o.kind === "manifest")
      .map(o => ({
        manifestId: o.id, publishedAt: o.created, size: o.size
      })))
  }
}

export interface RestorePointPreview {
  point: RestorePoint
  notes: number
  attachments: number
  objects: number
  missing: string[]
  error?: string
}

async function readManifest(
  key: CryptoKey, manifestId: string
): Promise<{ manifest: Manifest; chunks: string[] }> {
  const read = async (id: string) => decodeManifestBytes(
    await decryptCachedBlob(id, () => getObject(id),
      raw => decryptObject(key, id, "manifest", raw)))
  const root = await read(manifestId)
  let chunks: string[] = []
  let joined: unknown = root
  if ((root as { schemaVersion?: unknown } | null)?.schemaVersion === 3) {
    const chunked = checkManifest<{ chunks: string[] }>(
      chunkedRootSchema, root, "корень")
    chunks = chunked.chunks
    const parts = await Promise.all(chunks.map(async id =>
      checkManifest<Parameters<typeof joinManifest>[1][number]>(
        manifestPartSchema, await read(id), "часть")))
    joined = joinManifest(chunked, parts)
  }
  return {
    manifest: checkManifest<Manifest>(manifestSchema, joined, "содержимое"),
    chunks
  }
}

// Предпросмотр точки: только чтение. Ничего не восстанавливает и
// не затирает; показывает состав и доступность объектов в реестре.
export async function previewRestorePoint(
  key: CryptoKey, point: RestorePoint, knownIds?: Set<string>
): Promise<RestorePointPreview> {
  try {
    const { manifest, chunks } = await readManifest(key, point.manifestId)
    const refs = manifestReferencedIds(point.manifestId, manifest, chunks)
    const known = knownIds ?? new Set(
      (await listObjects()).objects.map(o => o.id))
    return {
      point,
      notes: manifest.notes?.length ?? 0,
      attachments: Object.keys(manifest.attachments ?? {}).length,
      objects: refs.size,
      missing: [...refs].filter(id => id !== "header" && !known.has(id))
    }
  } catch (error) {
    return {
      point, notes: 0, attachments: 0, objects: 0, missing: [],
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

// Защищённый набор для GC. Любая нечитаемая точка — ошибка:
// чистка обязана остановиться, а не удалить её зависимости.
export async function restorePointProtectedIds(
  key: CryptoKey
): Promise<{ ids: Set<string>; points: RestorePoint[] }> {
  const points = await fetchRestorePoints()
  const ids = new Set<string>()
  for (const point of points) {
    try {
      const { manifest, chunks } = await readManifest(key, point.manifestId)
      for (const id of manifestReferencedIds(
        point.manifestId, manifest, chunks)) ids.add(id)
    } catch (error) {
      throw new Error(
        "Точка восстановления от " +
        new Date(point.publishedAt).toLocaleDateString("ru-RU") +
        " не читается (" +
        (error instanceof Error ? error.message : String(error)) +
        "). Сборка мусора остановлена, чтобы не удалить её объекты.")
    }
  }
  return { ids, points }
}
