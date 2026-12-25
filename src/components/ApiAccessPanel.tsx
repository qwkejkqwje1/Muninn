import { useState } from "react"
import { Copy, Check, KeyRound, RefreshCw } from "lucide-react"
import { issueApiKey } from "../core/cloud-client"

interface ApiAccessPanelProps {
  disabled: boolean
  onPullNow: () => Promise<number>
  inboxPublicPem?: string
  onEnableSealedInbox: () => Promise<string>
}

export default function ApiAccessPanel({
  disabled,
  onPullNow,
  inboxPublicPem,
  onEnableSealedInbox
}: ApiAccessPanelProps) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [pullBusy, setPullBusy] = useState(false)
  const [sealBusy, setSealBusy] = useState(false)
  const [token, setToken] = useState("")
  const [copied, setCopied] = useState(false)
  const [status, setStatus] = useState("")

  const endpoint =
    typeof window !== "undefined"
      ? window.location.origin + "/api/v1/inbox"
      : "https://<ваш-домен>/api/v1/inbox"

  async function createKey(e: React.FormEvent) {
    e.preventDefault()
    const clean = name.trim()
    if (!clean) return
    setBusy(true)
    setStatus("")
    setToken("")
    try {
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
          : "Во входящем API сейчас нет новых записей."
      )
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Не удалось проверить входящие."
      )
    } finally {
      setPullBusy(false)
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
          disabled={disabled || busy || !name.trim()}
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
