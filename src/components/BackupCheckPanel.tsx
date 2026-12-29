import { useEffect, useRef, useState } from "react"
import { checkInput } from "../core/backup-archive"
import { ShieldCheck } from "lucide-react"
import { journal, readBackup, type BackupReport } from "../core/backup-read"
import { logDiag } from "../core/diag-log"

// «Проверить копию»: всё локально и только на чтение — ни сети, ни
// записи в хранилище.
export default function BackupCheckPanel() {
  const [file, setFile] = useState<File | null>(null)
  const [secret, setSecret] = useState("")
  const [recovery, setRecovery] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState("")
  const [report, setReport] = useState<BackupReport>()
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])

  async function run() {
    if (!file || !secret || busy) return
    setBusy(true)
    setReport(undefined)
    setError("")
    setProgress("Чтение файла…")
    logDiag("info", "Проверка копии: старт, байт " + file.size)
    const control = new AbortController()
    active.current = control
    try {
      checkInput(file.size)
      const bytes = new Uint8Array(await file.arrayBuffer())
      const result = await readBackup(bytes, secret, {
        signal: control.signal,
        recoveryMode: recovery,
        onProgress: journal("Проверка копии", (stage, done, total) =>
          setProgress(`${stage}: ${done} / ${total}`))
      })
      control.signal.throwIfAborted()
      const r = result.report
      setReport(r)
      setSecret("")
      logDiag(r.fatal || r.broken.length ? "error" : "info", r.fatal
        ? "Проверка копии: финиш, архив не читается"
        : `Проверка копии: финиш, заметок ${r.notes}, вложений ` +
          `${r.images + r.files}, версий ${r.versions}, битых ${r.broken.length}`)
    } catch (e) {
      const message = e instanceof Error ? e.message : "неизвестная ошибка"
      setError(control.signal.aborted ? "Проверка отменена." : "Проверка прервана: " + message)
      logDiag("error", "Проверка копии: прервана, " + message)
    } finally {
      active.current = null
      setProgress("")
      setBusy(false)
    }
  }

  return (
    <div className="backup-check">
      <h3>Проверить копию</h3>
      <p className="muted">
        Расшифровывает архив .muninn.zip на этом устройстве и сверяет
        содержимое. Хранилище не меняется, никуда ничего не отправляется.
      </p>
      <div className="row wrap">
        <button
          type="button" className="outlined" disabled={busy}
          onClick={() => input.current?.click()}
        >
          {file ? file.name : "Выбрать .muninn.zip"}
        </button>
        <input
          hidden ref={input} type="file" accept=".zip"
          onChange={e => {
            setFile(e.target.files?.[0] ?? null)
            setReport(undefined)
            setError("")
            e.target.value = ""
          }}
        />
        <input
          type="password" autoComplete="off" disabled={busy} value={secret}
          aria-label={recovery ? "Ключ восстановления копии" : "Мастер-пароль копии"}
          placeholder={recovery ? "Ключ восстановления" : "Мастер-пароль копии"}
          onChange={e => setSecret(e.target.value)}
        />
        <label className="import-inline">
          <input
            type="checkbox" checked={recovery} disabled={busy}
            onChange={e => setRecovery(e.target.checked)}
          />
          Это ключ восстановления
        </label>
        <button
          type="button" className="primary"
          disabled={busy || !file || !secret} onClick={() => void run()}
        >
          <ShieldCheck size={15} />
          Проверить копию
        </button>
        {busy && <button type="button" className="outlined" onClick={() => active.current?.abort()}>Отменить проверку</button>}
      </div>
      {progress && <p className="muted" role="status">{progress}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {report && (report.fatal
        ? <p className="error" role="alert">{report.fatal}</p>
        : (
          <div role="status">
            <p>
              Заметок: {report.notes} (из них в корзине: {report.trashed}) ·
              Вложений: {report.images + report.files} (картинок: {report.images},
              файлов: {report.files}) · Версий истории: {report.versions} ·
              Битых: <b>{report.broken.length}</b>
              {report.createdAt
                ? " · Копия от " + new Date(report.createdAt).toLocaleString("ru-RU")
                : ""}
            </p>
            {report.warnings.map(w => <p className="error" key={w}>{w}</p>)}
            {report.broken.length > 0 && (
              <pre className="diag-log">
                {report.broken.map(b =>
                  `${b.kind}: ${b.name} [${b.id}] — ${b.reason}`).join("\n")}
              </pre>
            )}
          </div>
        ))}
    </div>
  )
}
