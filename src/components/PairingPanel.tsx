import { useEffect, useMemo, useRef, useState } from "react"
import { QrCode, ShieldCheck, X } from "lucide-react"

import {
  approvePairing,
  cancelPairing,
  createPairing,
  getPairingStatus,
  type PairingClaim,
  type PairingCreated
} from "../core/cloud-client"
import {
  exportVaultKeyForPairing,
  type Session
} from "../core/crypto"
import {
  pairingFingerprint,
  pairingQrText,
  sealPairingPayload
} from "../core/pairing"
import { qrSvgPath } from "../core/qr"

type Stage =
  | "idle" | "waiting" | "claimed" | "approved"
  | "done" | "expired" | "cancelled"

// 1.0.29: QR-сопряжение нового устройства. QR создаётся только после
// ввода мастер-пароля: пароль проверяется локальной распаковкой
// passwordBox, на сервер не уходит. Сырой ключ держится в памяти
// только до подтверждения/отмены/истечения кода и зануляется.
export default function PairingPanel({
  session,
  disabled,
  onDone
}: {
  session?: Session
  disabled: boolean
  onDone?: () => void
}) {
  const [secret, setSecret] = useState("")
  const [stage, setStage] = useState<Stage>("idle")
  const [pairing, setPairing] = useState<PairingCreated | null>(null)
  const [claim, setClaim] = useState<PairingClaim | null>(null)
  const [fingerprint, setFingerprint] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState(0)
  const rawKeyRef = useRef<Uint8Array | null>(null)
  const pairingRef = useRef<PairingCreated | null>(null)
  const stageRef = useRef<Stage>("idle")
  pairingRef.current = pairing
  stageRef.current = stage

  const qrText = pairing
    ? pairingQrText(location.origin, pairing.id, pairing.code)
    : ""
  const qr = useMemo(
    () => qrText ? qrSvgPath(qrText) : null, [qrText])

  function wipeKey() {
    rawKeyRef.current?.fill(0)
    rawKeyRef.current = null
  }

  function finish(next: Stage, text: string) {
    wipeKey()
    setStage(next)
    setMessage(text)
    if (next === "done") onDone?.()
  }

  // Уход с экрана до подтверждения отменяет код: сырой ключ всё равно
  // зануляется, подтвердить заявку было бы уже нечем.
  useEffect(() => () => {
    wipeKey()
    const current = pairingRef.current
    if (current && ["waiting", "claimed"].includes(stageRef.current)) {
      void cancelPairing(current.id).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!pairing || !["waiting", "claimed", "approved"].includes(stage)) {
      return
    }
    let active = true
    const tick = async () => {
      const remain = Math.max(
        0, Math.ceil((pairing.expiresAt - Date.now()) / 1000))
      setLeft(remain)
      if (!remain) {
        if (active) {
          finish("expired",
            "Код истёк. Создайте новый QR, если устройство ещё нужно подключить.")
        }
        return
      }
      try {
        const status = await getPairingStatus(pairing.id)
        if (!active) return
        if (status.status === "claimed" && status.claim) {
          setClaim(status.claim)
          setFingerprint(
            await pairingFingerprint(status.claim.publicKey))
          setStage("claimed")
        } else if (status.status === "consumed") {
          finish("done",
            "Готово: новое устройство получило доступ и войдёт без пароля. " +
            "Отозвать его можно в списке устройств ниже.")
        } else if (status.status === "expired") {
          finish("expired",
            "Код истёк. Создайте новый QR, если устройство ещё нужно подключить.")
        } else if (status.status === "cancelled") {
          finish("cancelled", "Сопряжение отменено.")
        }
      } catch {
        // Сеть моргнула: следующий опрос через 2 секунды.
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 2000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
    // finish стабильна по смыслу; зависимость только от сопряжения/этапа.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairing, stage])

  async function start() {
    if (!session || busy || !secret) return
    setBusy(true)
    setMessage("")
    try {
      // Проверка пароля локально: неверный пароль не распакует ключ,
      // и QR не будет создан.
      const raw = await exportVaultKeyForPairing(session.envelope, secret)
      setSecret("")
      try {
        const created = await createPairing(session.vault.id)
        rawKeyRef.current = raw
        setPairing(created)
        setClaim(null)
        setFingerprint("")
        setStage("waiting")
        setLeft(Math.ceil((created.expiresAt - Date.now()) / 1000))
      } catch (error) {
        raw.fill(0)
        throw error
      }
    } catch {
      setSecret("")
      setMessage(
        "Не удалось создать QR: проверьте мастер-пароль и связь с сервером.")
    } finally {
      setBusy(false)
    }
  }

  async function approve() {
    if (!pairing || !claim || !session || busy) return
    const raw = rawKeyRef.current
    if (!raw) {
      finish("expired", "Ключ уже очищен. Создайте новый QR.")
      return
    }
    setBusy(true)
    setMessage("")
    try {
      const sealed = await sealPairingPayload({
        pairingId: pairing.id,
        vaultId: session.vault.id,
        deviceId: claim.deviceId,
        claimPublicKey: claim.publicKey,
        rawVaultKey: raw
      })
      await approvePairing(pairing.id, sealed.tokenHash, sealed.payload)
      wipeKey()
      setStage("approved")
      setMessage(
        "Подтверждено. Новое устройство забирает доступ…")
    } catch (error) {
      setMessage(error instanceof Error
        ? error.message
        : "Не удалось подтвердить сопряжение.")
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (!pairing || busy) return
    setBusy(true)
    try {
      await cancelPairing(pairing.id)
      finish("cancelled", "Сопряжение отменено, код больше не действует.")
    } catch {
      finish("cancelled",
        "Сопряжение остановлено на этом устройстве; код истечёт сам.")
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    wipeKey()
    setPairing(null)
    setClaim(null)
    setFingerprint("")
    setMessage("")
    setStage("idle")
  }

  if (!session) return null

  return (
    <div className="pairing-panel">
      <h4>
        <QrCode size={17} /> Подключить устройство по QR
      </h4>
      <p className="muted">
        На новом устройстве откройте Muninn и выберите «Войти по QR».
        Код действует 5 минут и срабатывает один раз; доступ выдаётся
        только после вашего подтверждения здесь.
      </p>

      {stage === "idle" && (
        <form
          className="row wrap"
          onSubmit={event => {
            event.preventDefault()
            void start()
          }}
        >
          <input
            type="password"
            autoComplete="current-password"
            placeholder="Мастер-пароль"
            value={secret}
            disabled={disabled || busy}
            onChange={event => setSecret(event.target.value)}
            required
          />
          <button
            type="submit"
            className="primary"
            disabled={disabled || busy || !secret}
          >
            <QrCode size={16} />
            {busy ? "Проверяем пароль…" : "Показать QR"}
          </button>
          <small className="muted">
            Пароль нужен, чтобы чужой человек с разблокированным
            устройством не подключил своё. Пароль проверяется на этом
            устройстве и на сервер не отправляется.
          </small>
        </form>
      )}

      {pairing && qr &&
        ["waiting", "claimed", "approved"].includes(stage) && (
        <div className="pairing-qr">
          <svg
            viewBox={qr.viewBox}
            role="img"
            aria-label="QR-код сопряжения нового устройства"
          >
            <rect width="100%" height="100%" fill="#fff" />
            <path d={qr.path} fill="#111" />
          </svg>
          <p className="muted">
            Осталось {Math.floor(left / 60)}:
            {String(left % 60).padStart(2, "0")}. Не фотографируйте и
            не отправляйте этот QR другим людям.
          </p>
          <details>
            <summary>Код для ручного ввода</summary>
            <code className="pairing-code">
              {pairing.id}.{pairing.code}
            </code>
          </details>
        </div>
      )}

      {stage === "waiting" && (
        <p className="muted">Ждём, пока новое устройство отсканирует QR…</p>
      )}

      {stage === "claimed" && claim && (
        <div className="pairing-confirm">
          <p>
            <ShieldCheck size={17} /> Подключить устройство
            {" "}<strong>«{claim.name}»</strong>?
          </p>
          <p className="muted">
            Отпечаток заявки: <code>{fingerprint}</code>. Сверьте его
            с отпечатком на экране нового устройства. Если заявку
            подавали не вы — отклоните.
          </p>
          <div className="row wrap">
            <button
              type="button"
              className="primary"
              disabled={disabled || busy}
              onClick={() => void approve()}
            >
              Подтвердить подключение
            </button>
            <button
              type="button"
              className="outlined"
              disabled={disabled || busy}
              onClick={() => void cancel()}
            >
              <X size={16} /> Отклонить
            </button>
          </div>
        </div>
      )}

      {stage === "approved" && (
        <p className="muted">{message || "Подтверждено…"}</p>
      )}

      {(stage === "waiting" || stage === "approved") && (
        <button
          type="button"
          className="outlined"
          disabled={busy}
          onClick={() => void cancel()}
        >
          <X size={16} /> Отменить сопряжение
        </button>
      )}

      {["done", "expired", "cancelled"].includes(stage) && (
        <>
          {message && <p className="muted">{message}</p>}
          <button
            type="button"
            className="outlined"
            disabled={disabled || busy}
            onClick={reset}
          >
            <QrCode size={16} /> Подключить ещё устройство
          </button>
        </>
      )}

      {message && ["idle", "waiting", "claimed"].includes(stage) && (
        <p className="error">{message}</p>
      )}
    </div>
  )
}
