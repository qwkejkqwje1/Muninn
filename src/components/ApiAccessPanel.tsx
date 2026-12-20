import { useState } from "react"
import { Copy, Check, KeyRound, RefreshCw } from "lucide-react"
import { issueApiKey } from "../core/cloud-client"

interface ApiAccessPanelProps {
  disabled: boolean
  onPullNow: () => Promise<number>
}

export default function ApiAccessPanel({
  disabled,
  onPullNow
}: ApiAccessPanelProps) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [pullBusy, setPullBusy] = useState(false)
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
  const curlExample =
    `curl -X POST "${endpoint}" \\\n` +
    `  -H "Authorization: Bearer ${displayToken}" \\\n` +
    `  -H "Content-Type: application/json" \\\n` +
    `  -d '{"mode":"task","text":"Проверить отчёт завтра !! @Работа #api"}'`

  const pythonExample =
    `import requests\n\n` +
    `requests.post(\n` +
    `    "${endpoint}",\n` +
    `    headers={"Authorization": "Bearer ${displayToken}"},\n` +
    `    json={"mode": "task", "text": "Позвонить клиенту завтра !!", "folder": "Входящие"}\n` +
    `)`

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
        <summary>Примеры запросов (curl и Python)</summary>
        <p className="muted">
          Поля JSON: <code>text</code> (или <code>title</code> + <code>body</code>),{" "}
          <code>mode</code> (<code>"note"</code> | <code>"task"</code> | <code>"checklist"</code>),{" "}
          опционально <code>folder</code> и <code>tags</code>. Понимает даты словами
          (<code>сегодня</code>, <code>завтра</code>), приоритеты <code>!</code>/<code>!!</code>/<code>!!!</code>{" "}
          и <code>@Папка</code>.
        </p>
        <pre>{curlExample}</pre>
        <pre>{pythonExample}</pre>
      </details>
    </div>
  )
}
