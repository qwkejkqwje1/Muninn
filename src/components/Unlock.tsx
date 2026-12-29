import { APP_VERSION } from "../core/version"
import { checkInput, BackupLimit } from "../core/backup-archive"
import { confirmDialog } from "./ConfirmDialog"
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

import { openV2, publishNew, importV1ToV2, replaceVault } from "../core/vault-v2"
// portable/backup-read (fflate) грузятся только при восстановлении
// из копии, а не в стартовом бандле экрана входа.
import { storage as localStorageAdapter } from "../core/storage-v1-local"
import RavenLogo from "./RavenLogo"

interface Props {
  existing: Envelope | null
  // 1.0.7: хэш заголовка при загрузке для CAS recovery-смены.
  existingDigest?: string | null
  onOpen: (s: Session, remember: boolean) => void
}

export default function Unlock({
  existing,
  existingDigest,
  onOpen
}: Props) {
  const [password, setPassword] = useState("")
  const [repeat, setRepeat] = useState("")
  const [recover, setRecover] = useState(false)
  const [nextPass, setNextPass] = useState("")
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState("")
  const [error, setError] = useState("")
  // Подсказка, а не ошибка: показывается спокойным цветом.
  const [notice, setNotice] = useState("")
  const [imported, setImported] =
    useState<Envelope | null>(null)
  const [importedZip, setImportedZip] =
    useState<Uint8Array | null>(null)

  const [pending, setPending] =
    useState<{
      session: Session
      recovery: string
    } | null>(null)

  const [confirmed, setConfirmed] = useState(false)
  // Запомнить устройство: следующий вход без пароля и ключа.
  const [remember, setRemember] = useState(true)

  const hasBackup = Boolean(imported || importedZip)
  const source = imported ?? existing
  const isUnlocking = Boolean(source || importedZip)

  const [localVault, setLocalVault] =
    useState<Envelope | null>(null)

  useEffect(() => {
    if (existing) return
    localStorageAdapter.read()
      .then(setLocalVault)
      .catch(() => setLocalVault(null))
  }, [existing])

  function migrateLocal() {
    if (!localVault || busy) return
    setError("")
    setImported(localVault)
    setNotice("Введите мастер-пароль прежнего хранилища, чтобы перенести его в облако.")
  }

  async function submit(e: FormEvent) {
    e.preventDefault()

    if (busy) return
    setNotice("")

    setError("")
    setBusy(true)

    try {
      if (!isUnlocking) {
        if (password.length < 12) {
          throw new Error("Минимум 12 символов")
        }

        if (password !== repeat) {
          throw new Error("Пароли не совпадают")
        }

        setStage("Создаём ключи хранилища…")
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
        if (importedZip) {
          if (existing && !(await confirmDialog({
            title: "Заменить хранилище",
            message: "Резервная копия .muninn.zip заменит текущее облачное хранилище. Текущие заметки в облаке будут заменены содержимым копии.",
            confirmLabel: "Заменить",
            danger: true
          }))) {
            setError("Импорт отменён.")
            return
          }
          const { journal } = await import("../core/backup-read")
          const { restoreChunkedZip } = await import("../core/portable")
          const show = journal("Восстановление копии", (stage, done, total) =>
            setNotice(`${stage}: ${done} / ${total}`))
          const restored = await restoreChunkedZip(
            importedZip,
            password,
            recover,
            nextPass,
            {
              onProgress: show,
              acceptIncomplete: report => confirmDialog({
                title: "Архив неполный",
                message:
                  "Битых объектов: " + report.broken.length +
                  ". Первые из них:\n" +
                  report.broken.slice(0, 5)
                    .map(b => b.name + " — " + b.reason).join("\n") +
                  "\n\nВосстановить всё остальное? Повреждённое может быть потеряно.",
                confirmLabel: "Восстановить остальное",
                danger: true
              })
            }
          )
          opened = await replaceVault(restored, (done, total) =>
            show("Загрузка в облако", done, total))
          setNotice("")
        } else if (imported) {
          if (existing && !(await confirmDialog({
            title: "Заменить хранилище",
            message: "Резервная копия заменит текущее облачное хранилище. Текущие заметки в облаке будут заменены содержимым копии.",
            confirmLabel: "Заменить",
            danger: true
          }))) {
            setError("Импорт отменён.")
            return
          }
          opened = await importV1ToV2(imported, password)
        } else {
          opened = await openV2(
            existing!, password, recover, nextPass, setStage,
            existingDigest ?? undefined)
        }
        onOpen(opened, remember)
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
      setStage("")
    }
  }

  async function finishCreation() {
    if (!pending || busy || !confirmed) return

    setBusy(true)

    try {
      const opened = await publishNew(pending.session)
      onOpen(opened, remember)
    } catch {
      setError(
        "Не удалось сохранить хранилище в облако. " +
        "Проверьте интернет и ключ доступа и нажмите кнопку " +
        "ещё раз, не закрывая вкладку: ключ восстановления " +
        "выше пока относится к ещё не созданному хранилищу. " +
        "Если закроете вкладку сейчас, при новой попытке " +
        "будет выдан другой ключ."
      )
    } finally {
      setBusy(false)
    }
  }

  async function readBackup(file: File) {
    try {
      if (file.name.toLowerCase().endsWith(".zip")) {
        checkInput(file.size)
        const bytes = new Uint8Array(await file.arrayBuffer())
        setImportedZip(bytes)
        setImported(null)
        setError("")
        setPassword("")
        return
      }

      if (file.size > 26 * 1024 * 1024) {
        throw new Error()
      }

      const data = JSON.parse(await file.text())

      setImported(envelopeSchema.parse(data))
      setImportedZip(null)
      setError("")
      setPassword("")
    } catch (error) {
      setError(error instanceof BackupLimit ? error.message : "Некорректный архив .muninn или .muninn.zip.")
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
            без мастер-пароля. Muninn не хранит его в открытом
            виде и не сможет показать этот же ключ позже: если
            потеряете его, но помните мастер-пароль, в настройках
            при смене пароля можно будет выпустить новый ключ
            восстановления —
            старый при этом перестанет работать.
          </p>

          <p className="muted">
            Хранилище ещё не создано: оно появится в облаке
            только после нажатия кнопки ниже. Если публикация
            не удастся, не закрывайте вкладку и нажмите кнопку
            ещё раз — ключ останется на этом экране. Если
            вкладку закрыть до успешной публикации, хранилище
            может оказаться не созданным, и этот ключ не
            подойдёт: при новой попытке будет выдан другой
            ключ, сохранить нужно будет именно его. Если же
            данные успели записаться в облако, вход по
            мастер-паролю и этому ключу будет работать.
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
        <div className="logo-big">
          <RavenLogo size={74} />
        </div>

        <h1>Muninn</h1>

        <p className="muted">
          {hasBackup
            ? "Восстановление резервной копии"
            : existing
              ? "Ваше хранилище заблокировано"
              : "Создайте личное хранилище"}
        </p>

        <input
          type="password"
          autoComplete={isUnlocking ? "current-password" : "new-password"}
          placeholder={recover
            ? "Ключ восстановления"
            : "Мастер-пароль"}
          value={password}
          onChange={e => setPassword(e.target.value)}
          required
        />

        {!isUnlocking && (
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

        {notice && <p className="muted">{notice}</p>}
        {error && <p className="error">{error}</p>}

        <label className="check">
          <input
            type="checkbox"
            checked={remember}
            onChange={e => setRemember(e.target.checked)}
          />
          Запомнить это устройство: в следующий раз вход без пароля
        </label>
        {remember && (
          <small className="muted">
            Пароль не сохраняется. Устройство получает свой токен и
            неизвлекаемый ключ; отозвать можно в Настройки → Устройства.
          </small>
        )}

        <button
          className="primary full"
          disabled={busy}
          type="submit"
        >
          <LockKeyhole size={17} />

          {busy
            ? (stage || "Обработка…")
            : !isUnlocking
              ? "Продолжить"
              : recover
                ? "Восстановить доступ"
                : "Разблокировать"}
        </button>

        {isUnlocking && (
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
            Восстановить из .muninn / .muninn.zip

            <input
              hidden
              disabled={busy}
              type="file"
              accept=".muninn,.zip"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) void readBackup(f)
                e.target.value = ""
              }}
            />
          </label>
        )}

        {(imported || importedZip) && existing && (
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
          Muninn {APP_VERSION} · Облачное хранилище
        </small>
      </form>
    </main>
  )
}
