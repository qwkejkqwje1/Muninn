import {
  useEffect,
  useState,
  type FormEvent,
  type ReactNode
} from "react"

import {
  Cloud,
  ShieldCheck,
  LoaderCircle
} from "lucide-react"

import {
  connectCloud
} from "../core/cloud-client"
import { loadTrusted } from "../core/trusted"

interface Props {
  children: ReactNode
}

export default function CloudAccess({
  children
}: Props) {
  const [connected, setConnected] =
    useState(false)

  const [token, setToken] =
    useState("")

  const [busy, setBusy] =
    useState(false)

  const [error, setError] =
    useState("")

  useEffect(() => {
    loadTrusted().then(async trusted => {
      if (!trusted) return
      try {
        await connectCloud(trusted.token)
        setConnected(true)
      } catch { /* покажем обычную форму */ }
    }).catch(() => {})
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()

    if (
      busy ||
      token.trim().length < 40
    ) {
      return
    }

    setBusy(true)
    setError("")

    try {
      await connectCloud(token)

      setToken("")

      setConnected(true)
    } catch {
      setError(
        "Не удалось подключиться. " +
        "Проверьте ключ доступа и интернет."
      )
    } finally {
      setBusy(false)
    }
  }

  if (connected) {
    return <>{children}</>
  }

  return (
    <main className="gate">
      <form
        className="gate-box cloud-gate"
        onSubmit={submit}
      >
        <img
          className="logo-big"
          src="/icon-192.png"
          alt=""
        />

        <h1>Muninn</h1>

        <div className="cloud-caption">
          <Cloud size={17} />

          <span>
            Облачное хранилище
          </span>
        </div>

        <p className="muted">
          Подключитесь к своему серверу,
          чтобы открыть заметки и задачи.
        </p>

        <input
          type="password"
          value={token}
          autoComplete="off"
          spellCheck={false}
          placeholder="Ключ доступа к серверу"
          onChange={event =>
            setToken(event.target.value)
          }
          required
        />

        {error && (
          <div className="error">
            {error}
          </div>
        )}

        <button
          type="submit"
          className="primary full"
          disabled={
            busy ||
            token.trim().length < 40
          }
        >
          {busy
            ? <LoaderCircle
                className="spin"
                size={18}
              />

            : <Cloud size={18} />
          }

          {busy
            ? "Подключение…"
            : "Подключиться"
          }
        </button>

        <div className="cloud-privacy">
          <ShieldCheck size={16} />

          <span>
            Расшифровка только на устройстве
          </span>
        </div>

        <small>
          Muninn Cloud · 0.6.0-alpha
        </small>
      </form>
    </main>
  )
}
