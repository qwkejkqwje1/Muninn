import { useState } from "react"

import type { Session } from "../core/crypto"
import {
  fetchRestorePoints, previewRestorePoint,
  type RestorePointPreview
} from "../core/restore-points"

// 1.0.31: точки восстановления — дневные манифесты за 30 дней.
// Панель только читает: состав точки и доступность её объектов.
// Восстановление поверх текущего состояния отсюда не делается,
// чтобы ничего не затереть молча.
export default function RestorePointsPanel({
  session, disabled
}: {
  session: Session
  disabled: boolean
}) {
  const [rows, setRows] = useState<RestorePointPreview[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function check() {
    setBusy(true)
    setError("")
    try {
      const points = await fetchRestorePoints()
      const previews: RestorePointPreview[] = []
      for (const point of points)
        previews.push(await previewRestorePoint(session.key, point))
      setRows(previews)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h4>Точки восстановления</h4>
      <p className="muted">
        Дневные состояния хранилища за 30 дней и пять последних.
        Сборка мусора не удаляет объекты, на которые ссылаются эти
        точки. Проверка ниже только читает: состав точки и наличие
        её объектов в облаке, текущие данные не меняются.
      </p>
      <button
        type="button"
        className="outlined"
        disabled={disabled || busy}
        onClick={() => void check()}
      >
        {busy ? "Проверяю…" : "Показать и проверить точки"}
      </button>
      {error && <p className="muted">{error}</p>}
      {rows && (
        rows.length === 0
          ? <p className="muted">Точек пока нет: они появятся после сохранений.</p>
          : <ul>
              {rows.map(row => (
                <li key={row.point.manifestId}>
                  {new Date(row.point.publishedAt).toLocaleString("ru-RU")}
                  {row.point.current ? " — текущая" : ""}
                  {row.error
                    ? ": не читается (" + row.error + ")"
                    : ": заметок " + row.notes +
                      ", вложений " + row.attachments +
                      ", объектов " + row.objects +
                      (row.missing.length
                        ? ", НЕ ХВАТАЕТ объектов: " + row.missing.length
                        : ", все объекты на месте")}
                </li>
              ))}
            </ul>
      )}
    </div>
  )
}
