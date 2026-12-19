import { useEffect, useState } from "react"
import { Copy, LoaderCircle } from "lucide-react"

import {
  getBackends, syncMirrorBatch, type BackendsInfo
} from "../core/cloud-client"

const NAMES: Record<string, string> = {
  s3: "S3-совместимое (R2, Backblaze B2, Wasabi, MinIO…)",
  webdav: "WebDAV (Nextcloud, Koofr, Яндекс.Диск, NAS…)"
}


function SecretRow({ name, value }: { name: string; value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <li>
      <code>{name}</code> = <code>{value}</code>{" "}
      <button onClick={async () => {
        await navigator.clipboard.writeText(value).catch(() => {})
        setCopied(true)
      }}>{copied ? "Скопировано" : "Копировать"}</button>
    </li>
  )
}

// Помощник подключения внешнего облака: пошагово, с готовыми
// именами и значениями секретов для дашборда Cloudflare.
// Сами секреты в приложение не вводятся и в браузер не попадают.
function ConnectWizard() {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<"yandex" | "webdav" | "s3">("yandex")
  const [login, setLogin] = useState("")
  const [url, setUrl] = useState("")
  const [bucket, setBucket] = useState("muninn-vault")
  const [endpoint, setEndpoint] = useState("")

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}>
        Помощник подключения облака
      </button>
    )
  }

  const provider = kind === "s3" ? "s3" : "webdav"

  return (
    <div className="connect-wizard">
      <h5>Подключение внешнего облака</h5>
      <p className="muted">
        Заметки в облаке не видны: туда уезжают только зашифрованные
        объекты со случайными именами. Провайдер не увидит ни текст,
        ни названия, ни папки, ни картинки.
      </p>

      <div className="row wrap">
        <button className={kind === "yandex" ? "primary" : ""}
          onClick={() => setKind("yandex")}>Яндекс Диск</button>
        <button className={kind === "webdav" ? "primary" : ""}
          onClick={() => setKind("webdav")}>Другой WebDAV</button>
        <button className={kind === "s3" ? "primary" : ""}
          onClick={() => setKind("s3")}>S3 / R2 / B2</button>
      </div>

      {kind === "yandex" && (
        <ol>
          <li>В Яндекс ID создайте пароль приложения типа WebDAV
            (не основной пароль). Он даёт доступ ко всему Диску —
            спокойнее отдельный аккаунт.</li>
          <li>Введите свой логин Яндекса ниже — помощник соберёт
            готовые значения секретов.</li>
        </ol>
      )}
      {kind !== "s3" && (
        <label>
          Логин
          <input value={login} autoComplete="off" spellCheck={false}
            onChange={e => setLogin(e.target.value)} />
        </label>
      )}
      {kind === "webdav" && (
        <label>
          Адрес WebDAV (https://…)
          <input value={url} autoComplete="off" spellCheck={false}
            placeholder="https://dav.example.com/remote.php/dav/files/me"
            onChange={e => setUrl(e.target.value)} />
        </label>
      )}
      {kind === "s3" && (
        <>
          <label>
            Endpoint
            <input value={endpoint} autoComplete="off" spellCheck={false}
              placeholder="https://<account>.r2.cloudflarestorage.com"
              onChange={e => setEndpoint(e.target.value)} />
          </label>
          <label>
            Бакет (приватный)
            <input value={bucket} autoComplete="off" spellCheck={false}
              onChange={e => setBucket(e.target.value)} />
          </label>
        </>
      )}

      <p>В дашборде Cloudflare: Workers &amp; Pages → muninn →
        Settings → Variables and Secrets. Добавьте секреты:</p>
      <ul>
        {kind === "yandex" && <>
          <SecretRow name="WEBDAV_URL" value="https://webdav.yandex.ru" />
          <SecretRow name="WEBDAV_USER" value={login || "ваш-логин"} />
          <li><code>WEBDAV_PASSWORD</code> = пароль приложения
            (введите прямо в дашборд, сюда не вставляйте)</li>
        </>}
        {kind === "webdav" && <>
          <SecretRow name="WEBDAV_URL" value={url || "https://…"} />
          <SecretRow name="WEBDAV_USER" value={login || "ваш-логин"} />
          <li><code>WEBDAV_PASSWORD</code> = пароль приложения</li>
        </>}
        {kind === "s3" && <>
          <SecretRow name="S3_ENDPOINT" value={endpoint || "https://…"} />
          <SecretRow name="S3_BUCKET" value={bucket} />
          <SecretRow name="S3_REGION" value="auto" />
          <li><code>S3_ACCESS_KEY_ID</code> и
            <code> S3_SECRET_ACCESS_KEY</code> — ключи провайдера,
            прямо в дашборд</li>
        </>}
        <SecretRow name="BLOB_BULK" value={provider} />
        <SecretRow name="BLOB_MIRROR" value={provider} />
      </ul>
      <p className="muted">
        BLOB_BULK переносит тяжёлые вложения во внешнее облако —
        это расширение места. BLOB_MIRROR держит там полную вторую
        копию. После добавления секретов нужен передеплой проекта,
        затем здесь появится кнопка «Догнать зеркало».
      </p>
      <button onClick={() => setOpen(false)}>Свернуть помощник</button>
    </div>
  )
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
      <ConnectWizard />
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
