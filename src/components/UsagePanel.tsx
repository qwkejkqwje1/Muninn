import { useEffect, useState } from "react"
import { getUsage } from "../core/cloud-client"

// Бесплатные суточные лимиты; сброс в 00:00 UTC.
const LIMITS: Record<string, [string, number]> = {
  "d1": ["D1 (заметки)", 100000],
  "primary": ["KV", 1000],
  "webdav": ["Koofr (запасная запись)", 0]
}

export function UsagePanel() {
  const [rows, setRows] = useState<{ store: string; writes: number }[]>()
  const [error, setError] = useState(false)

  useEffect(() => {
    getUsage().then(setRows, () => setError(true))
  }, [])

  return (
    <>
      <h3>Записи за сегодня</h3>
      {error && <p className="muted">Счётчики недоступны.</p>}
      {rows?.length === 0 && <p className="muted">Сегодня записей не было.</p>}
      {rows?.map(row => {
        const [name, limit] = LIMITS[row.store] ?? [row.store, 0]
        return (
          <p key={row.store}>
            {name}: {row.writes}
            {limit > 0 && <> из {limit} <progress value={row.writes} max={limit} /></>}
          </p>
        )
      })}
      <p className="muted">
        Оценка по объектам, сброс в 00:00 UTC. Служебные записи D1 не учтены,
        точные цифры есть в панели Cloudflare.
      </p>
    </>
  )
}
