import { useState } from "react"
import {
  clearDiagLog, formatDiagLog, readDiagLog
} from "../core/diag-log"
import { APP_VERSION } from "../core/version"

export default function DiagLogPanel() {
  const [entries, setEntries] = useState(readDiagLog)
  const [copied, setCopied] = useState(false)
  const errors = entries.filter(e => e.level === "error").length

  return (
    <div>
      <p className="muted">
        Последние события и ошибки синхронизации на этом устройстве.
        В облако журнал не отправляется.
        {entries.length
          ? " Записей: " + entries.length + ", ошибок: " + errors + "."
          : " Пока пусто."}
      </p>
      {entries.length > 0 && (
        <pre className="diag-log">{formatDiagLog(entries.slice(-50))}</pre>
      )}
      <div className="row">
        <button
          type="button"
          className="outlined"
          onClick={() => setEntries(readDiagLog())}
        >
          Обновить
        </button>
        <button
          type="button"
          className="outlined"
          disabled={!entries.length}
          onClick={() => {
            void navigator.clipboard?.writeText(formatDiagLog(entries))
            setCopied(true)
          }}
        >
          {copied ? "Скопировано" : "Копировать журнал"}
        </button>
        <button
          type="button"
          className="outlined"
          onClick={() => {
            const report = [
              "Muninn " + APP_VERSION,
              "Время: " + new Date().toISOString(),
              "Браузер: " + navigator.userAgent,
              "Сеть: " + (navigator.onLine ? "есть" : "нет"),
              "",
              formatDiagLog(readDiagLog())
            ].join("\n")
            const url = URL.createObjectURL(
              new Blob([report], { type: "text/plain;charset=utf-8" }))
            const link = document.createElement("a")
            link.href = url
            link.download = "muninn-diagnostics.txt"
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 1000)
          }}
        >
          Скачать отчёт
        </button>
        <button
          type="button"
          className="outlined"
          disabled={!entries.length}
          onClick={() => {
            clearDiagLog()
            setEntries([])
          }}
        >
          Очистить
        </button>
      </div>
    </div>
  )
}
