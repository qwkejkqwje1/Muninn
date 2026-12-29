import { useEffect, useRef, useState } from "react"
import { Camera, QrCode, ShieldCheck, X } from "lucide-react"

import {
  claimPairing,
  getPairingResult
} from "../core/cloud-client"
import { deviceIdentity, renameDevice } from "../core/devices"
import {
  createPairingClaimKeys,
  openPairingPayload,
  pairingFingerprint,
  parsePairingCode,
  type PairingClaimKeys
} from "../core/pairing"
import { saveTrust } from "../core/trust"

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue?: string }[]>
}

interface ClaimContext {
  id: string
  vaultId: string
  deviceId: string
  keys: PairingClaimKeys
  expiresAt: number
}

// 1.0.29: вход нового устройства по QR. Камера — где браузер умеет
// BarcodeDetector; ручной ввод кода работает всегда. После
// подтверждения на старом устройстве пакет открывается эфемерным
// ключом, trust сохраняется, и дальше вход идёт без пароля.
export default function PairingJoin({
  onJoined
}: {
  onJoined: (token: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState("")
  const [name, setName] = useState(() => deviceIdentity().name)
  const [stage, setStage] = useState<
    "idle" | "waiting" | "done">("idle")
  const [fingerprint, setFingerprint] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [left, setLeft] = useState(0)
  const claimRef = useRef<ClaimContext | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const scanTimerRef = useRef<number | null>(null)

  // Ссылка из QR (#pair=…) открывает форму с уже подставленным кодом.
  useEffect(() => {
    const parsed = parsePairingCode(location.hash)
    if (parsed) {
      setCode(parsed.id + "." + parsed.code)
      setOpen(true)
    }
  }, [])

  function stopCamera() {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current)
      scanTimerRef.current = null
    }
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    setScanning(false)
  }

  useEffect(() => stopCamera, [])

  useEffect(() => {
    if (stage !== "waiting" || !claimRef.current) return
    let active = true
    const claim = claimRef.current
    const tick = async () => {
      const remain = Math.max(
        0, Math.ceil((claim.expiresAt - Date.now()) / 1000))
      setLeft(remain)
      if (!remain) {
        if (active) {
          setStage("idle")
          setMessage(
            "Код истёк. Создайте новый QR на доверенном устройстве.")
        }
        return
      }
      try {
        const result = await getPairingResult(
          claim.id, claim.keys.claimSecret)
        if (!active) return
        if (result.status === "approved" && result.payload) {
          const opened = await openPairingPayload({
            pairingId: claim.id,
            vaultId: claim.vaultId,
            deviceId: claim.deviceId,
            privateKey: claim.keys.privateKey,
            payload: result.payload
          })
          await saveTrust({
            deviceId: claim.deviceId,
            token: opened.token,
            key: opened.key,
            vaultId: opened.vaultId,
            issuedAt: Date.now()
          })
          history.replaceState(null, "", location.pathname + location.search)
          setStage("done")
          setMessage("Готово, открываем хранилище…")
          await onJoined(opened.token)
        }
      } catch (error) {
        if (!active) return
        const status = (error as { status?: number })?.status
        if (status === 410 || status === 401) {
          setStage("idle")
          setMessage(error instanceof Error
            ? error.message
            : "Сопряжение завершено или истекло. Создайте новый QR.")
        }
        // Сетевые сбои переживает следующий опрос.
      }
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 2000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
    // onJoined стабильна по смыслу вызывающего экрана.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage])

  async function startClaim(text: string) {
    if (busy || stage === "waiting") return
    const parsed = parsePairingCode(text)
    if (!parsed) {
      setMessage(
        "Не похоже на код сопряжения. Вставьте ссылку из QR или код целиком.")
      return
    }
    if (!name.trim()) {
      setMessage("Укажите имя этого устройства.")
      return
    }
    setBusy(true)
    setMessage("")
    try {
      const identity = renameDevice(name)
      const keys = await createPairingClaimKeys()
      const claimed = await claimPairing({
        id: parsed.id,
        code: parsed.code,
        deviceId: identity.id,
        name: identity.name,
        publicKey: keys.publicKey,
        claimSecretHash: keys.claimSecretHash
      })
      claimRef.current = {
        id: parsed.id,
        vaultId: claimed.vaultId,
        deviceId: identity.id,
        keys,
        expiresAt: claimed.expiresAt
      }
      setFingerprint(await pairingFingerprint(keys.publicKey))
      setLeft(Math.ceil((claimed.expiresAt - Date.now()) / 1000))
      setStage("waiting")
    } catch (error) {
      setMessage(error instanceof Error
        ? error.message
        : "Не удалось отправить заявку сопряжения.")
    } finally {
      setBusy(false)
    }
  }

  async function startCamera() {
    setMessage("")
    const Detector = (window as unknown as {
      BarcodeDetector?: new (options: { formats: string[] }) =>
        BarcodeDetectorLike
    }).BarcodeDetector
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      setMessage(
        "Этот браузер не умеет сканировать QR камерой. " +
        "Отсканируйте QR обычной камерой телефона или вставьте код вручную.")
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false
      })
      streamRef.current = stream
      setScanning(true)
      // Видео монтируется после setScanning; поток подцепим в эффекте ниже.
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          void videoRef.current.play().catch(() => {})
        }
      })
      const detector = new Detector({ formats: ["qr_code"] })
      scanTimerRef.current = window.setInterval(() => {
        const video = videoRef.current
        if (!video || video.readyState < 2) return
        void detector.detect(video).then(found => {
          const raw = found[0]?.rawValue
          if (raw && parsePairingCode(raw)) {
            stopCamera()
            setCode(raw)
            void startClaim(raw)
          }
        }).catch(() => {})
      }, 300)
    } catch {
      stopCamera()
      setMessage(
        "Камера недоступна или доступ запрещён. Вставьте код вручную.")
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="outlined full"
        onClick={() => setOpen(true)}
      >
        <QrCode size={17} /> Войти по QR с доверенного устройства
      </button>
    )
  }

  return (
    <section className="gate-box pairing-join">
      <h2>
        <QrCode size={20} /> Вход по QR
      </h2>
      <p className="muted">
        На доверенном устройстве откройте Настройки → Устройства →
        «Подключить устройство по QR», введите мастер-пароль и
        отсканируйте код здесь. Доступ выдастся только после
        подтверждения на том устройстве.
      </p>

      {stage === "idle" && (
        <>
          <label className="setting">
            Имя этого устройства
            <input
              maxLength={80}
              value={name}
              disabled={busy}
              onChange={event => setName(event.target.value)}
            />
          </label>
          {scanning ? (
            <>
              <video
                ref={videoRef}
                className="pairing-video"
                playsInline
                muted
              />
              <button
                type="button"
                className="outlined full"
                onClick={stopCamera}
              >
                <X size={16} /> Выключить камеру
              </button>
            </>
          ) : (
            <button
              type="button"
              className="primary full"
              disabled={busy}
              onClick={() => void startCamera()}
            >
              <Camera size={17} /> Сканировать QR камерой
            </button>
          )}
          <label className="setting">
            Или вставьте код / ссылку из QR
            <input
              value={code}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              placeholder="код сопряжения"
              onChange={event => setCode(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="primary full"
            disabled={busy || !code.trim()}
            onClick={() => void startClaim(code)}
          >
            <ShieldCheck size={17} />
            {busy ? "Отправляем заявку…" : "Запросить подключение"}
          </button>
        </>
      )}

      {stage === "waiting" && (
        <>
          <p>
            <ShieldCheck size={17} /> Заявка отправлена. Подтвердите
            подключение на доверенном устройстве.
          </p>
          <p className="muted">
            Отпечаток заявки: <code>{fingerprint}</code> — он должен
            совпадать с отпечатком на том устройстве. Осталось
            {" "}{Math.floor(left / 60)}:
            {String(left % 60).padStart(2, "0")}.
          </p>
          <button
            type="button"
            className="outlined full"
            onClick={() => {
              claimRef.current = null
              setStage("idle")
              setMessage(
                "Ожидание остановлено. Заявка на сервере истечёт сама; " +
                "на доверенном устройстве её можно отклонить.")
            }}
          >
            <X size={16} /> Отменить ожидание
          </button>
        </>
      )}

      {stage === "done" && <p className="muted">{message}</p>}
      {message && stage !== "done" && <p className="error">{message}</p>}

      {stage === "idle" && (
        <button
          type="button"
          className="ghost full"
          disabled={busy}
          onClick={() => {
            stopCamera()
            setOpen(false)
            setMessage("")
          }}
        >
          Войти ключом сервера
        </button>
      )}
    </section>
  )
}
