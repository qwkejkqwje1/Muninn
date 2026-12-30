import { useState } from "react"
import { Copy, Check, KeyRound, RefreshCw } from "lucide-react"
import {
  issueApiKey, type StuckInboxItem
} from "../core/cloud-client"
import {
  exportVaultKeyForPairing, type Session
} from "../core/crypto"
import { confirmDialog } from "./ConfirmDialog"

interface ApiAccessPanelProps {
  disabled: boolean
  // 1.0.36: выпуск inbox-токена (клиппер/API) с доверенного
  // устройства — после локальной проверки мастер-пароля, как QR.
  session?: Session
  onPullNow: () => Promise<number>
  inboxPublicPem?: string
  onEnableSealedInbox: () => Promise<string>
  // Нерасшифрованные записи очереди входящих (шифротекст):
  // счётчик, скачивание и удаление — см. use-inbox.
  inboxStuck?: StuckInboxItem[]
  onDeleteStuckInbox?: () => Promise<number>
}

const STUCK_REASONS: Record<StuckInboxItem["reason"], string> = {
  "no-key": "нет ключа E2EE Inbox на этом устройстве",
  "undecryptable": "не расшифровывается текущим ключом Inbox",
  "widget-no-key": "команда виджета, а виджет не подключён",
  "widget-undecryptable": "команда виджета не расшифровывается"
}

export default function ApiAccessPanel({
  disabled,
  session,
  onPullNow,
  inboxPublicPem,
  onEnableSealedInbox,
  inboxStuck = [],
  onDeleteStuckInbox
}: ApiAccessPanelProps) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [pullBusy, setPullBusy] = useState(false)
  const [sealBusy, setSealBusy] = useState(false)
  const [stuckBusy, setStuckBusy] = useState(false)
  const [token, setToken] = useState("")
  const [copied, setCopied] = useState(false)
  const [status, setStatus] = useState("")
  const [masterPassword, setMasterPassword] = useState("")

  const endpoint =
    typeof window !== "undefined"
      ? window.location.origin + "/api/v1/inbox"
      : "https://<ваш-домен>/api/v1/inbox"

  // 1.0.36: мастер-пароль проверяется локальной распаковкой
  // passwordBox (как при QR-сопряжении) и на сервер не уходит.
  // Без него токен не выпускается: разблокированное доверенное
  // устройство само по себе не должно раздавать доступы.
  async function verifyMasterPassword(): Promise<void> {
    if (!session) {
      throw new Error(
        "Сессия хранилища недоступна. Перезайдите с мастер-паролем " +
        "и повторите.")
    }
    if (!masterPassword) {
      throw new Error(
        "Введите мастер-пароль выше: он нужен для выпуска токена " +
        "и проверяется на этом устройстве.")
    }
    try {
      const raw = await exportVaultKeyForPairing(
        session.envelope, masterPassword)
      raw.fill(0)
    } catch {
      throw new Error(
        "Неверный мастер-пароль. Токен не выпущен.")
    } finally {
      setMasterPassword("")
    }
  }

  // Строка подключения: адрес, токен «только добавление» и открытый ключ.
  async function connectClipper() {
    setStatus("")
    setSealBusy(true)
    try {
      await verifyMasterPassword()
      const publicKey = inboxPublicPem ?? await onEnableSealedInbox()
      const { token } = await issueApiKey("Расширение Chrome")
      const config = JSON.stringify({ url: location.origin, token, publicKey })
      setToken(config)
      await navigator.clipboard.writeText(config)
      setStatus("Строка подключения скопирована. Вставьте её в расширение.")
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Не удалось подключить расширение.")
    } finally {
      setSealBusy(false)
    }
  }

  async function createKey(e: React.FormEvent) {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return
    setBusy(true)
    setStatus("")
    setToken("")
    try {
      await verifyMasterPassword()
      const issued = await issueApiKey(clean)
      setToken(issued.token)
      setName("")
      setStatus(
        "Ключ создан (показывается один раз). Отозвать его можно в списке устройств ниже."
      )
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Не удалось создать API-ключ."
      )
    } finally {
      setBusy(false)
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setStatus("Не удалось скопировать в буфер обмена.")
    }
  }

  async function pull() {
    setPullBusy(true)
    setStatus("")
    try {
      const count = await onPullNow()
      setStatus(
        count > 0
          ? `Загружено и зашифровано записей из API: ${count}.`
          : "Новых записей для импорта во входящем API нет."
      )
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Не удалось проверить входящие."
      )
    } finally {
      setPullBusy(false)
    }
  }

  function downloadStuck() {
    const payload = JSON.stringify({
      exportedAt: new Date().toISOString(),
      note: "Нерасшифрованные записи очереди входящих Muninn " +
        "(шифротекст как на сервере).",
      items: inboxStuck
    }, null, 2)
    const url = URL.createObjectURL(
      new Blob([payload], { type: "application/json" }))
    const a = document.createElement("a")
    a.href = url
    a.download = "muninn-inbox-undecryptable.json"
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  async function deleteStuck() {
    if (!onDeleteStuckInbox || !inboxStuck.length) return
    const ok = await confirmDialog({
      title: "Удалить нерасшифрованные записи?",
      message:
        "С сервера будут удалены записи очереди входящих, " +
        "которые это устройство не смогло расшифровать: " +
        inboxStuck.length + ". Восстановить их после удаления " +
        "нельзя. Если ключ мог прийти с другого устройства " +
        "позже, сначала синхронизируйтесь и нажмите " +
        "«Проверить входящие». Скачать копии можно кнопкой рядом.",
      confirmLabel: "Удалить записи",
      danger: true
    })
    if (!ok) return
    setStuckBusy(true)
    setStatus("")
    try {
      const deleted = await onDeleteStuckInbox()
      setStatus("Удалено нерасшифрованных записей: " + deleted + ".")
    } catch (err) {
      setStatus(err instanceof Error
        ? err.message : "Не удалось удалить записи.")
    } finally {
      setStuckBusy(false)
    }
  }

  const displayToken = token || "<ВАШ_API_КЛЮЧ_mdt_...>"
  const scriptExample =
    `MUNINN_URL="${endpoint.replace("/api/v1/inbox", "")}" \\\n` +
    `MUNINN_KEY="${displayToken}" \\\n` +
    `node scripts/seal-inbox.mjs inbox-public.pem "Проверить отчёт завтра !!" task`

  return (
    <div className="api-panel">
      <p className="muted">
        Внешние программы (скрипты, боты, быстрые команды) могут отправлять
        заметки и задачи по API-ключу <code>mdt_…</code>. Ключ имеет область{" "}
        <strong>только добавление (inbox)</strong>: прочитать ваше зашифрованное
        хранилище по нему нельзя. При открытии Muninn забирает очередь,
        шифрует записи локально и удаляет их с сервера.
      </p>

      <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
        <input
          type="password"
          autoComplete="current-password"
          placeholder="Мастер-пароль для выпуска токена"
          value={masterPassword}
          disabled={disabled || busy || sealBusy}
          onChange={e => setMasterPassword(e.target.value)}
        />
        <small className="muted">
          Нужен для создания API-ключа и подключения расширения,
          как при подключении устройства по QR. Проверяется на этом
          устройстве и на сервер не отправляется. Главный ключ
          доступа для этого больше не нужен.
        </small>
      </div>

      <form className="row wrap api-key-form" onSubmit={e => void createKey(e)}>
        <input
          className="flex"
          value={name}
          maxLength={80}
          placeholder="Название интеграции (например, Python-бот)"
          onChange={e => setName(e.target.value)}
        />
        <button
          type="submit"
          className="primary"
          disabled={disabled || busy || !name.trim() || !masterPassword}
        >
          <KeyRound size={15} />
          {busy ? "Создание…" : "Создать API-ключ"}
        </button>
        <button
          type="button"
          className="outlined"
          disabled={disabled || pullBusy}
          onClick={() => void pull()}
        >
          <RefreshCw size={15} className={pullBusy ? "spin" : ""} />
          Проверить входящие
        </button>
      </form>

      {token && (
        <div className="api-token-box">
          <div className="row">
            <strong>Новый API-ключ (сохраните сейчас):</strong>
            <div className="spacer" />
            <button type="button" onClick={() => void copy(token)}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? "Скопировано" : "Копировать"}
            </button>
          </div>
          <code className="recovery">{token}</code>
        </div>
      )}

      {status && <p className="muted">{status}</p>}

      {inboxStuck.length > 0 && (
        <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
          <strong>
            Нерасшифрованные записи входящих: {inboxStuck.length}
          </strong>
          <p className="muted">
            Эти записи лежат в серверной очереди и не импортируются:
            {" "}{[...new Set(inboxStuck.map(
              item => STUCK_REASONS[item.reason]))].join("; ")}.
            Очередь вмещает 200 записей: когда она заполнится,
            новые записи будут отклоняться (INBOX_FULL). Скачайте
            записи как есть (шифротекст) или удалите их, если ключ
            для них уже не появится.
          </p>
          <div className="row wrap" style={{ gap: 8 }}>
            <button type="button" className="outlined"
              onClick={downloadStuck}>
              Скачать записи (JSON)
            </button>
            {onDeleteStuckInbox && (
              <button type="button" className="outlined"
                disabled={disabled || stuckBusy}
                onClick={() => void deleteStuck()}>
                {stuckBusy ? "Удаление…" : "Удалить с сервера"}
              </button>
            )}
          </div>
          <ul className="muted">
            {inboxStuck.slice(0, 10).map(item => (
              <li key={item.id}>
                {item.createdAt
                  ? new Date(item.createdAt).toLocaleString("ru-RU")
                  : "без даты"}
                {" · "}{STUCK_REASONS[item.reason]}
              </li>
            ))}
            {inboxStuck.length > 10 && (
              <li>…и ещё {inboxStuck.length - 10}</li>
            )}
          </ul>
        </div>
      )}

      <details className="import-details">
        <summary>Как отправить запись</summary>
        <p className="muted">
          Сервер принимает только зашифрованные сообщения. Включите E2EE для
          Inbox ниже, сохраните публичный ключ в файл{" "}
          <code>inbox-public.pem</code> и используйте скрипт{" "}
          <code>scripts/seal-inbox.mjs</code> из репозитория (Node 20+).
        </p>
        <pre>{scriptExample}</pre>
      </details>

      <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <strong>Zero-Knowledge E2EE для Inbox (RSA-OAEP + AES-256-GCM)</strong>
        <p className="muted" style={{ margin: "4px 0 8px" }}>
          Обязательно для API: внешний скрипт шифрует заметку публичным ключом
          до отправки, открытый текст сервер отклоняет.
        </p>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="outlined" disabled={disabled || sealBusy || !masterPassword}
            onClick={connectClipper}>Подключить расширение Chrome</button>
          <button
            type="button"
            className="outlined"
            disabled={disabled || sealBusy}
            onClick={async () => {
              setSealBusy(true)
              setStatus("")
              try {
                await onEnableSealedInbox()
                setStatus("Пара ключей E2EE Inbox создана и сохранена в зашифрованном хранилище.")
              } catch (err) {
                setStatus(err instanceof Error ? err.message : "Не удалось создать ключ Inbox.")
              } finally {
                setSealBusy(false)
              }
            }}
          >
            {sealBusy
              ? "Генерация RSA-2048…"
              : inboxPublicPem
                ? "Перевыпустить E2EE-ключ Inbox"
                : "Создать ключ Inbox"}
          </button>
          {inboxPublicPem && (
            <button
              type="button"
              onClick={() => void copy(inboxPublicPem)}
            >
              <Copy size={14} /> Скопировать публичный ключ (PEM)
            </button>
          )}
        </div>
        {inboxPublicPem && (
          <details className="import-details" style={{ marginTop: 8 }}>
            <summary>Публичный ключ SPKI PEM (формат MUNINN-SEALED-V1)</summary>
            <pre>{inboxPublicPem}</pre>
          </details>
        )}
      </div>
    </div>
  )
}
