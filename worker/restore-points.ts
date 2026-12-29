import type { Env } from "./env.js"
import { json } from "./shared.js"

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

export async function manifestRows(env: Env): Promise<ManifestRow[]> {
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

export function restorePointIds(rows: ManifestRow[], now = Date.now()): Set<string> {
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

export async function listRestorePoints(env: Env): Promise<Response> {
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
