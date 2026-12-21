import { useState } from "react"
import {
  clearDiagLog, formatDiagLog, readDiagLog
} from "../core/diag-log"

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
