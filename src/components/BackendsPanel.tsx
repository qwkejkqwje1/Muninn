import { useEffect, useState } from "react"
import { Copy, LoaderCircle } from "lucide-react"

import {
  getBackends, syncMirrorBatch, type BackendsInfo
} from "../core/cloud-client"

const NAMES: Record<string, string> = {
  s3: "S3-совместимое (R2, Backblaze B2, Wasabi, MinIO…)",
  webdav: "WebDAV (Nextcloud, Koofr, Яндекс.Диск, NAS…)"
}

// Состояние внешних хранилищ. Доступы к ним лежат секретами на
// сервере и в браузер не попадают: здесь только названия ролей.
export default function BackendsPanel() {
  const [info, setInfo] = useState<BackendsInfo | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState("")

  useEffect(() => {
    getBackends().then(setInfo).catch(() =>
      setError("Не удалось получить состояние хранилищ."))
  }, [])

  async function syncMirror() {
    setBusy(true)
    setReport("")
    setError("")
    let offset = 0, copied = 0, present = 0, failed = 0
    try {
      for (;;) {
        const part = await syncMirrorBatch(offset)
        if (!part.enabled) {
          setReport("Зеркало не подключено.")
          return
        }
        copied += part.copied
        present += part.present
        failed += part.failed
        offset = part.nextOffset
        setReport(`Проверено ${offset} объектов…`)
        if (part.done) break
      }
      setReport(
        `Готово. Скопировано: ${copied}, уже было: ${present}` +
        (failed ? `, не удалось: ${failed} (повторите позже)` : "") + ".")
    } catch {
      setError("Синхронизация прервана. Повторите: уже скопированное " +
        "заново не копируется.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="backends">
      <h4>Хранилища шифротекста</h4>
      {error && <p className="error">{error}</p>}
      {info && (
        <ul className="muted">
          <li>Основное: Cloudflare ({
            info.primary === "kv-or-r2" ? "KV или R2" : info.primary})</li>
          <li>
            Тяжёлые вложения: {info.bulk
              ? NAMES[info.bulk] ?? info.bulk
              : "в основном хранилище"}
          </li>
          <li>
            Зеркало (вторая копия): {info.mirror
              ? NAMES[info.mirror] ?? info.mirror
              : "не подключено"}
          </li>
        </ul>
      )}
      <p className="muted">
        Все объекты зашифрованы на устройстве до отправки: внешний
        провайдер видит только непрозрачные файлы со случайными
        именами. Подключение — секретами окружения, см. docs/STORAGE.md.
      </p>
      {info?.mirror && (
        <>
          <button onClick={() => void syncMirror()} disabled={busy}>
            {busy
              ? <LoaderCircle size={16} className="spin" />
              : <Copy size={16} />}
            Догнать зеркало
          </button>
          {report && <p className="muted">{report}</p>}
        </>
      )}
    </div>
  )
}
