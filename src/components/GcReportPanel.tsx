import { useState } from "react"

import {
  GC_REASONS, gcReportCsv, type GcReason, type GcReport, type Total
} from "../core/gc-report"
import { formatBytes } from "../core/storage-usage"
import { autoGcPlan, loadAutoGcSeen } from "../core/auto-gc"

const line = (total: Total) => `${total.count} · ${formatBytes(total.bytes)}`

function download(report: GcReport) {
  const url = URL.createObjectURL(new Blob(
    ["\ufeff" + gcReportCsv(report)], { type: "text/csv;charset=utf-8" }))
  const link = document.createElement("a")
  link.href = url
  link.download = "muninn-gc-candidates.csv"
  link.click()
  URL.revokeObjectURL(url)
}

// Отчёт без кнопок удаления: только посмотреть и скачать.
export default function GcReportPanel(
  { build }: { build: () => Promise<GcReport> }
) {
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<GcReport | null>(null)
  const [error, setError] = useState("")

  return (
    <div className="gc-report">
      <button type="button" disabled={busy} onClick={async () => {
        setBusy(true)
        setError("")
        setReport(null)
        try { setReport(await build()) }
        catch (cause) { setError((cause as Error).message) }
        finally { setBusy(false) }
      }}>
        {busy ? "Считаю…" : "Отчёт о мусоре (ничего не удаляет)"}
      </button>
      {error && <p className="error">{error}</p>}
      {report && (
        <>
          <ul className="muted">
            <li>Всего в облаке: {line(report.total)}</li>
            <li>Нужны сейчас: {line(report.live)}</li>
            <li>Держит история версий: {line(report.history)}</li>
            <li>Моложе 10 минут, не трогаются: {line(report.fresh)}</li>
            <li>
              Авто-чистка уберёт сама (замечены ненужными больше
              недели назад):{" "}
              {line(autoGcPlan(
                report, report.createdAt, loadAutoGcSeen()).total)}
            </li>
            {(Object.keys(GC_REASONS) as GcReason[]).map(reason => (
              <li key={reason}>
                Кандидаты — {GC_REASONS[reason]}: {line(report.reasons[reason])}
              </li>
            ))}
          </ul>
          {report.missing.length > 0 && (
            <p className="error">
              Нужных объектов нет в облаке: {report.missing.length}. Ничего не
              чистите, сделайте экспорт и «Проверить копию».
            </p>
          )}
          {report.candidates.length > 0 && (
            <button type="button" onClick={() => download(report)}>
              Скачать список кандидатов (CSV)
            </button>
          )}
          <p className="muted">
            Перед любой чисткой: экспорт сделан и проверен, второе устройство
            закрыто, распознавание текста (OCR) выключено.
          </p>
        </>
      )}
    </div>
  )
}
