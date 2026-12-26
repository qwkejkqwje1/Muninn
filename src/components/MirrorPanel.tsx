import { useState } from "react"
import { Copy, LoaderCircle, Search } from "lucide-react"

import {
  catchUpMirror, checkMirror, describeStatus, lagOf, lastFullMirror,
  type MirrorStatus
} from "../core/mirror"

function when(at: number): string {
  return new Date(at).toLocaleString("ru-RU")
}

export default function MirrorPanel(
  { sharedWithBulk }: { sharedWithBulk: boolean }
) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<MirrorStatus | null>(null)
  const [report, setReport] = useState("")
  const [error, setError] = useState("")
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const full = lastFullMirror()

  async function run(catchUp: boolean) {
    setBusy(true)
    setError("")
    setProgress(null)
    try {
      let current = await checkMirror(setReport)
      setStatus(current)
      if (!catchUp) {
        setReport("")
        return
      }
      const result = await catchUpMirror(current, part => {
        setProgress([part.done, part.total])
        setReport(`Копирую: ${part.done} / ${part.total} · ` +
          `скопировано ${part.copied}, ${part.perMinute} объектов/мин`)
      })
      // Итог — только по новой проверке самого зеркала.
      current = await checkMirror(setReport)
      setStatus(current)
      setReport(`Скопировано ${result.copied}, уже было ${result.present}, ` +
        `не удалось ${result.failed}` +
        (result.stopped ? ". Остановлено: несколько пачек подряд с ошибкой"
          : "") +
        (result.firstError ? `. Ошибка: ${result.firstError}` : "") + ".")
    } catch (cause) {
      setReport("")
      setError((cause as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mirror-panel">
      <p className="muted">
        Последний раз полным на этом устройстве:{" "}
        {full ? `${when(full.at)}, объектов ${full.total}` : "ещё не проверялось"}.
      </p>
      <p className="muted">
        После смены пароля нажмите «Догнать зеркало»: заголовок хранилища
        в зеркале переписывается при догоне, а проверка по наличию и размеру
        старый заголовок от нового не отличает.
      </p>
      {sharedWithBulk && (
        <p className="muted">
          Вложения и зеркало настроены на один тип хранилища: у вложений там
          одна копия, а не две.
        </p>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        <button type="button" onClick={() => void run(false)} disabled={busy}>
          <Search size={16} />Проверить зеркало
        </button>
        <button type="button" onClick={() => void run(true)} disabled={busy}>
          {busy ? <LoaderCircle size={16} className="spin" />
            : <Copy size={16} />}
          Догнать зеркало
        </button>
      </div>
      {busy && progress && progress[1] > 0 && (
        <progress className="mirror-progress"
          value={progress[0]} max={progress[1]} />
      )}
      {report && <p className="muted">{report}</p>}
      {error && <p className="error">{error}</p>}
      {status && (
        <>
          <p className={lagOf(status) ? "error" : "muted"}>
            {lagOf(status)
              ? `Зеркало отстаёт на ${lagOf(status)}: `
              : "Зеркало полное (проверены наличие и размер): "}
            {describeStatus(status)}. Проверено {when(status.checkedAt)}.
          </p>
          {status.extra.length > 0 && (
            <details className="muted">
              <summary>
                Лишние в зеркале: {status.extra.length} (здесь не удаляются)
              </summary>
              <code>{status.extra.slice(0, 50).map(e => e.id).join(", ")}
                {status.extra.length > 50 ? " …" : ""}</code>
            </details>
          )}
        </>
      )}
    </div>
  )
}
