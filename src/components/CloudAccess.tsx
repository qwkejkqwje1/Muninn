import { APP_VERSION } from "../core/version"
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
  CloudError,
  connectCloud,
  primeCloudToken
} from "../core/cloud-client"
import { clearTrust, loadTrust } from "../core/trust"
import PairingJoin from "./PairingJoin"
import { clearFastSnapshot, loadFastSnapshot } from "../core/fast-cache"
import { clearPublicLinks } from "../core/external"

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

  // Доверенное устройство входит само: токен устройства вместо
  // ручного ввода серверного ключа.
  const [checking, setChecking] = useState(true)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    setChecking(true)

    loadTrust()
      .then(async trust => {
        if (!trust) return
        // Если есть зашифрованный локальный снимок — пускаем в приложение
        // мгновенно (<100 мс), не заставляя ждать сеть на экране «Muninn…».
        const cached = await loadFastSnapshot(trust.key, trust.vaultId)
        if (cached && active) {
          primeCloudToken(trust.token)
          setConnected(true)
          setChecking(false)
          void connectCloud(trust.token).catch(async failure => {
            if (
              failure instanceof CloudError &&
              (failure.status === 401 || failure.status === 403)
            ) {
              await clearTrust()
              await clearFastSnapshot()
              clearPublicLinks()
              location.reload()
              return
            }
            // Сети нет: connectCloud забыл токен, а без него после
            // возвращения интернета ничего бы не синхронизировалось.
            primeCloudToken(trust.token)
          })
          return
        }

        try {
          await connectCloud(trust.token)
          if (active) setConnected(true)
        } catch (failure) {
          if (
            failure instanceof CloudError &&
            (failure.status === 401 || failure.status === 403)
          ) {
            // Устройство отозвано или токен истёк.
            await clearTrust()
            await clearFastSnapshot()
            clearPublicLinks()
          } else if (active) {
            setError(
              "Нет связи с сервером. Доверенное устройство войдёт " +
              "само, когда появится интернет."
            )
          }
        }
      })
      .finally(() => { if (active) setChecking(false) })

    return () => { active = false }
  }, [retry])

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

  if (checking) {
    return <main className="gate">Muninn…</main>
  }

  return (
    <main className="gate pairing-gate">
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
            {error.startsWith("Нет связи") && (
              <>
                {" "}
                <button
                  type="button"
                  onClick={() => { setError(""); setRetry(n => n + 1) }}
                >
                  Повторить
                </button>
              </>
            )}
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
          Muninn Cloud · {APP_VERSION}
        </small>
      </form>
      <PairingJoin
        onJoined={async token => {
          await connectCloud(token)
          setConnected(true)
        }}
      />
    </main>
  )
}
