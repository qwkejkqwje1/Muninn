import { useEffect, useState } from "react"
import { Copy, LoaderCircle } from "lucide-react"

import {
  getBackends,
  syncMirrorBatch,
  testBackendConnection,
  type BackendsInfo,
  type BackendTestResult
} from "../core/cloud-client"

const NAMES: Record<string, string> = {
  s3: "S3-совместимое (R2, Backblaze B2, Wasabi, MinIO…)",
  webdav: "WebDAV (Koofr, Nextcloud, Яндекс.Диск, NAS…)"
}

// Koofr WebDAV (официальная справка koofr.eu): хост именно такой,
// регистр в пути важен — «Koofr» с большой буквы. Папка muninn/
// внутри создаётся воркером сама при первой записи.
export const KOOFR_WEBDAV_URL = "https://app.koofr.net/dav/Koofr"
export const KOOFR_PREFIX = "muninn/"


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
  const [kind, setKind] =
    useState<"koofr" | "yandex" | "webdav" | "s3">("koofr")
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
        <button className={kind === "koofr" ? "primary" : ""}
          onClick={() => setKind("koofr")}>
          Koofr (10 ГБ бесплатно) — рекомендуется</button>
        <button className={kind === "yandex" ? "primary" : ""}
          onClick={() => setKind("yandex")}>
          Яндекс Диск (нужна Яндекс 360)</button>
        <button className={kind === "webdav" ? "primary" : ""}
          onClick={() => setKind("webdav")}>Другой WebDAV</button>
        <button className={kind === "s3" ? "primary" : ""}
          onClick={() => setKind("s3")}>S3 / R2 / B2</button>
      </div>

      {kind === "koofr" && (
        <ol>
          <li>Аккаунт на{" "}
            <a href="https://koofr.eu" target="_blank"
              rel="noreferrer">koofr.eu</a>{" "}
            (10 ГБ бесплатно).</li>
          <li>В Koofr: Preferences → Password → Generate new
            password — сгенерируйте пароль приложения для WebDAV.
            Без него WebDAV не работает, основной пароль аккаунта
            не подойдёт. Сюда пароль не вставляйте — он вводится
            только в дашборд Cloudflare ниже.</li>
          <li>Введите email аккаунта Koofr ниже — помощник соберёт
            готовые значения секретов. Адрес и папка muninn/
            подставятся сами, папка в Koofr создастся при первой
            записи.</li>
        </ol>
      )}
      {kind === "yandex" && (
        <ol>
          <li>WebDAV у Яндекса теперь требует подписку Яндекс 360 —
            без неё не подключится.</li>
          <li>В Яндекс ID создайте пароль приложения типа WebDAV
            (не основной пароль). Он даёт доступ ко всему Диску —
            спокойнее отдельный аккаунт.</li>
          <li>Введите свой логин Яндекса ниже — помощник соберёт
            готовые значения секретов.</li>
        </ol>
      )}
      {kind !== "s3" && (
        <label>
          {kind === "koofr" ? "Email аккаунта Koofr" : "Логин"}
          <input value={login} autoComplete="off" spellCheck={false}
            type={kind === "koofr" ? "email" : "text"}
            placeholder={kind === "koofr" ? "you@example.com" : undefined}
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
        {kind === "koofr" && <>
          <SecretRow name="WEBDAV_URL" value={KOOFR_WEBDAV_URL} />
          <SecretRow name="WEBDAV_USER" value={login || "ваш-email"} />
          <li><code>WEBDAV_PASSWORD</code> = пароль приложения из
            Preferences → Password (введите прямо в дашборд, сюда
            не вставляйте)</li>
          <SecretRow name="WEBDAV_PREFIX" value={KOOFR_PREFIX} />
        </>}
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
      {kind === "koofr" && (
        <p className="muted">
          Адрес копируйте как есть: регистр букв важен
          («Koofr» с большой буквы).
        </p>
      )}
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
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<BackendTestResult | null>(null)
  const [progress, setProgress] = useState<{
    done: number
    total: number
    copied: number
    present: number
    failed: number
  } | null>(null)

  useEffect(() => {
    getBackends().then(setInfo).catch(() =>
      setError("Не удалось получить состояние хранилищ."))
  }, [])

  async function syncMirror() {
    setBusy(true)
    setReport("Проверяю подключение к зеркалу…")
    setProgress({ done: 0, total: 0, copied: 0, present: 0, failed: 0 })
    setError("")
    let cursor: string | null = null, seen = 0, copied = 0, present = 0, failed = 0, total = 0
    let firstError = ""
    try {
      for (;;) {
        const part = await syncMirrorBatch(cursor)
        if (!part.enabled) {
          setReport("Зеркало не подключено.")
          setProgress(null)
          return
        }
        copied += part.copied
        present += part.present
        failed += part.failed
        if (part.total && part.total > 0) total = part.total
        if (!firstError && part.firstError) firstError = part.firstError
        cursor = part.nextCursor
        seen += part.batch
        const effectiveTotal = Math.max(total, seen)
        setProgress({ done: seen, total: effectiveTotal, copied, present, failed })
        const pct = effectiveTotal
          ? Math.min(100, Math.round((seen / effectiveTotal) * 100))
          : 0
        setReport(
          effectiveTotal
            ? `Синхронизация: ${seen} / ${effectiveTotal} (${pct}%) · скопировано ${copied}, уже было ${present}`
            : `Проверено ${seen} объектов…`
        )
        if (part.done) break
      }
      setReport(
        `Готово. Скопировано: ${copied}, уже было: ${present}` +
        (failed ? `, не удалось: ${failed}` +
          (firstError ? ` (${firstError})` : "") : "") + ".")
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
          <li>Основное (заметки и манифесты): {
            info.primary === "kv-or-r2" ? "Cloudflare KV или R2"
              : info.primary === "d1" ? "Cloudflare D1"
              : NAMES[info.primary] ?? info.primary}</li>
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
      <div className="row wrap" style={{ gap: 8 }}>
        <ConnectWizard />
        <button
          type="button"
          className="outlined"
          disabled={testing || busy}
          onClick={async () => {
            setTesting(true)
            setTestResult(null)
            try {
              setTestResult(await testBackendConnection())
            } catch {
              setTestResult({
                ok: false,
                provider: "webdav",
                status: 0,
                latencyMs: 0,
                message: "Не удалось выполнить проверку соединения."
              })
            } finally {
              setTesting(false)
            }
          }}
        >
          {testing ? "Проверяю Koofr…" : "Проверить соединение с Koofr / WebDAV"}
        </button>
      </div>
      {testResult && (
        <p className={testResult.ok ? "muted" : "error"} style={{ marginTop: 6 }}>
          {testResult.ok ? "✓ " : "✕ "}
          {testResult.message}
          {testResult.latencyMs > 0 ? ` (${testResult.latencyMs} мс)` : ""}
        </p>
      )}
      {info?.mirror && (
        <>
          <button onClick={() => void syncMirror()} disabled={busy}>
            {busy
              ? <LoaderCircle size={16} className="spin" />
              : <Copy size={16} />}
            {busy ? "Синхронизирую…" : "Догнать зеркало"}
          </button>
          {progress && progress.total > 0 && (
            <progress
              className="mirror-progress"
              value={progress.done}
              max={progress.total}
            />
          )}
          {report && <p className="muted">{report}</p>}
        </>
      )}
    </div>
  )
}
