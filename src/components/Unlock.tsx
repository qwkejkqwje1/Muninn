import { useEffect, useState, type FormEvent } from "react"
import {
  LockKeyhole,
  ShieldCheck,
  Upload
} from "lucide-react"

import {
  createVault,
  envelopeSchema,
  type Session,
  type Envelope
} from "../core/crypto"

import { openV2, publishNew, importV1ToV2 } from "../core/vault-v2"
import { storage as localStorageAdapter } from "../core/storage-v1-local"
import { saveTrusted, trustedPassword } from "../core/trusted"
import { currentAccessToken } from "../core/cloud-client"

interface Props {
  existing: Envelope | null
  onOpen: (s: Session) => void
}

export default function Unlock({
  existing,
  onOpen
}: Props) {
  const [password, setPassword] = useState("")
  const [repeat, setRepeat] = useState("")
  const [recover, setRecover] = useState(false)
  const [nextPass, setNextPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [imported, setImported] =
    useState<Envelope | null>(null)

  const [pending, setPending] =
    useState<{
      session: Session
      recovery: string
    } | null>(null)

  const [confirmed, setConfirmed] = useState(false)
  const [trust, setTrust] = useState(true)

  // Доверенное устройство: открываем без ввода.
  useEffect(() => {
    const saved = trustedPassword()
    if (!saved || !existing || busy) return
    setBusy(true)
    openV2(existing, saved)
      .then(onOpen)
      .catch(() => setBusy(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing])

  const source = imported ?? existing

  const [localVault, setLocalVault] =
    useState<Envelope | null>(null)

  useEffect(() => {
    if (existing) return
    localStorageAdapter.read()
      .then(setLocalVault)
      .catch(() => setLocalVault(null))
  }, [existing])

  async function migrateLocal() {
    if (!localVault || busy) return
    setBusy(true)
    setError("")
    try {
      setImported(localVault)
      setError("Введите мастер-пароль локального хранилища для переноса в облако v2.")
      setBusy(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось перенести хранилище.")
      setBusy(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()

    if (busy) return

    setError("")
    setBusy(true)

    try {
      if (!source) {
        if (password.length < 12) {
          throw new Error("Минимум 12 символов")
        }

        if (password !== repeat) {
          throw new Error("Пароли не совпадают")
        }

        const created = await createVault(password)

        setPassword("")
        setRepeat("")
        setPending(created)
      } else {
        if (
          recover &&
          (nextPass.length < 12 || repeat !== nextPass)
        ) {
          throw new Error(
            "Проверьте новый пароль и его повтор."
          )
        }

        let opened: Session
        if (imported) {
          if (existing && !confirm(
            "Резервная копия заменит текущее облачное хранилище. Продолжить?"
          )) {
            setError("Импорт отменён.")
            return
          }
          opened = await importV1ToV2(imported, password)
        } else {
          opened = await openV2(existing!, password, recover, nextPass)
        }
        if (trust && !recover) {
          const token = currentAccessToken()
          if (token) await saveTrusted(token, password).catch(() => {})
        }
        onOpen(opened)
      }
    } catch (e) {
      if (e instanceof DOMException) {
        setError(
          e.name === "OperationError"
            ? "Неверный пароль, ключ или повреждённые данные."
            : "Ошибка браузерного хранилища: " + e.name
        )
      } else {
        setError(
          e instanceof Error
            ? e.message
            : "Не удалось открыть хранилище."
        )
      }
    } finally {
      setBusy(false)
    }
  }

  async function finishCreation() {
    if (!pending || busy || !confirmed) return

    setBusy(true)

    try {
      const opened = await publishNew(pending.session)
      onOpen(opened)
    } catch {
      setError(
        "Не удалось сохранить хранилище в облако. " +
        "Проверьте интернет и ключ доступа."
      )
    } finally {
      setBusy(false)
    }
  }

  async function readBackup(file: File) {
    try {
      if (file.size > 26 * 1024 * 1024) {
        throw new Error()
      }

      const data = JSON.parse(await file.text())

      setImported(envelopeSchema.parse(data))
      setError("")
      setPassword("")
    } catch {
      setError("Некорректный архив Muninn v1.")
    }
  }

  if (pending) {
    return (
      <main className="gate">
        <section className="gate-box">
          <ShieldCheck size={42} />

          <h2>Ключ восстановления</h2>

          <p>
            Запишите его и сохраните отдельно
            от резервных копий.
          </p>

          <code className="recovery">
            {pending.recovery}
          </code>

          <p className="muted">
            Этот ключ позволяет расшифровать хранилище
            без мастер-пароля. Больше мы его не покажем.
          </p>

          <label className="line">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
            />
            Я сохранил ключ
          </label>

          {error && <p className="error">{error}</p>}

          <button
            className="primary full"
            disabled={!confirmed || busy}
            onClick={finishCreation}
          >
            Создать хранилище
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="gate">
      <form className="gate-box" onSubmit={submit}>
        <img
          className="logo-big"
          src="/icon-192.png"
          alt=""
        />

        <h1>Muninn</h1>

        <p className="muted">
          {imported
            ? "Восстановление резервной копии"
            : existing
              ? "Ваше хранилище заблокировано"
              : "Создайте личное хранилище"}
        </p>

        <input
          type="password"
          autoComplete={source ? "current-password" : "new-password"}
          placeholder={recover
            ? "Ключ восстановления"
            : "Мастер-пароль"}
          value={password}
          onChange={e => setPassword(e.target.value)}
          required
        />

        {!source && (
          <>
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Повторите пароль"
              value={repeat}
              onChange={e => setRepeat(e.target.value)}
              required
            />

            <small>
              Минимум 12 символов. Лучше использовать
              длинную уникальную парольную фразу.
            </small>
          </>
        )}

        {recover && (
          <>
            <input
              type="password"
              autoComplete="new-password"
              placeholder="Новый мастер-пароль"
              value={nextPass}
              onChange={e => setNextPass(e.target.value)}
              required
            />

            <input
              type="password"
              autoComplete="new-password"
              placeholder="Повторите новый пароль"
              value={repeat}
              onChange={e => setRepeat(e.target.value)}
              required
            />
          </>
        )}

        {error && <p className="error">{error}</p>}
          {source && !recover && (
            <label className="row">
              <input
                type="checkbox"
                checked={trust}
                onChange={e => setTrust(e.target.checked)}
              />
              Доверять этому устройству 30 дней — вход без паролей
            </label>
          )}

        <button
          className="primary full"
          disabled={busy}
          type="submit"
        >
          <LockKeyhole size={17} />

          {busy
            ? "Обработка…"
            : !source
              ? "Продолжить"
              : recover
                ? "Восстановить доступ"
                : "Разблокировать"}
        </button>

        {source && (
          <button
            type="button"
            className="ghost full"
            disabled={busy}
            onClick={() => {
              setRecover(!recover)
              setPassword("")
              setRepeat("")
              setNextPass("")
              setError("")
            }}
          >
            {recover
              ? "Войти с паролем"
              : "Использовать ключ восстановления"}
          </button>
        )}

        {!existing && localVault && !imported && (
          <button
            type="button"
            className="outlined full"
            disabled={busy}
            onClick={migrateLocal}
          >
            Перенести локальное хранилище в облако
          </button>
        )}

        {(
          <label className="file-button">
            <Upload size={16} />
            Восстановить из файла .muninn

            <input
              hidden
              disabled={busy}
              type="file"
              accept=".muninn"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void readBackup(f)
                e.target.value = ""
              }}
            />
          </label>
        )}

        {imported && existing && (
          <small>
            После проверки пароля копия заменит текущее
            хранилище в облаке.
          </small>
        )}

        {imported && (
          <button
            type="button"
            onClick={() => {
              setImported(null)
              setRecover(false)
              setPassword("")
              setRepeat("")
            }}
          >
            Отменить импорт
          </button>
        )}

        <small>
          Muninn 0.6.0-alpha · Облачное хранилище
        </small>
      </form>
    </main>
  )
}
