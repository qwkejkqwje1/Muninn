import { useEffect, useState } from "react"
import { MonitorSmartphone, RefreshCw } from "lucide-react"

import {
  deleteDevice,
  listDevices,
  registerDevice,
  type DeviceRecord
} from "../core/cloud-client"
import {
  deviceIdentity,
  markDeviceRegistered,
  renameDevice
} from "../core/devices"
import {
  aiGrantRegistry, publicLinkRegistry
} from "../core/external"
import { confirmDialog } from "./ConfirmDialog"
import PairingPanel from "./PairingPanel"
import type { Session } from "../core/crypto"

function dateTime(value: number) {
  return new Date(value).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short"
  })
}

// Настройки → Устройства. Реестр имён и last_seen; доступ даёт
// общий серверный ключ, удаление записи доступ не отзывает.
export default function DevicesPanel({
  disabled,
  session
}: {
  disabled: boolean
  session?: Session
}) {
  const [identity, setIdentity] = useState(deviceIdentity)
  const [name, setName] = useState(identity.name)
  const [devices, setDevices] = useState<DeviceRecord[]>([])
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)

  async function refresh(register = false) {
    setBusy(true)
    setMessage("")

    try {
      if (register) {
        const current = deviceIdentity()
        await registerDevice(current.id, current.name)
        markDeviceRegistered()
      }
      setDevices(await listDevices())
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Не удалось загрузить устройства."
      )
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  return (
    <>
      <h3>Устройства</h3>
      <p className="muted">
        Имя устройства видно серверу. «Отозвать» немедленно отключает
        токен доверенного устройства или расширения: оно больше не
        войдёт без пароля. Устройство, которое входило по общему
        серверному ключу, этим не отключается — для него смените
        серверный ключ.
      </p>

      <PairingPanel
        session={session}
        disabled={disabled}
        onDone={() => void refresh(true)}
      />

      <label className="setting">
        Имя этого устройства
        <span className="row wrap">
          <input
            maxLength={80}
            value={name}
            disabled={disabled || busy}
            onChange={event => setName(event.target.value)}
          />
          <button
            className="primary"
            disabled={disabled || busy || !name.trim()}
            onClick={() => {
              setIdentity(renameDevice(name))
              void refresh(true)
            }}
          >
            Сохранить
          </button>
        </span>
      </label>

      {devices.map(device => (
        <div className="row wrap device-row" key={device.id}>
          <MonitorSmartphone size={18} />
          <div className="device-main">
            <span>
              {device.name}
              {device.id === identity.id ? " · Это устройство" : ""}
            </span>
            <small>
              В сети: {dateTime(device.lastSeen)}
              {(device.scopes ?? (device.access ? [device.access] : []))
                .map(scope => scope === "full"
                  ? " · полный доступ, вход без пароля"
                  : " · только отправка во входящие")}
            </small>
          </div>
          <div className="spacer" />
          <button
            className="outlined"
            disabled={disabled || busy}
            onClick={async () => {
              // 1.0.15: отзыв устройства не убивает доступы,
              // которые оно успело выпустить. Сервер не хранит,
              // кто их создал, поэтому показываем все действующие
              // и предлагаем проверить/отозвать отдельно.
              if (device.access) {
                const inboxOthers = devices.filter(d =>
                  d.id !== device.id &&
                  (d.scopes ?? []).includes("inbox")).length
                const links = publicLinkRegistry().length
                const grants = aiGrantRegistry().length
                const ok = await confirmDialog({
                  title: "Отозвать устройство?",
                  message:
                    `«${device.name}» потеряет доступ. Доступы, ` +
                    "выпущенные с него, сами не умрут. Сейчас " +
                    `действуют: inbox-устройств кроме него — ` +
                    `${inboxOthers}, публичных ссылок в реестре ` +
                    `этого устройства — ${links}, AI-выдач — ` +
                    `${grants}. Проверьте их во «Внешнем контуре» ` +
                    "и отзовите лишние; при подозрении на взлом " +
                    "надёжнее полная ротация ключа с отзывом.",
                  confirmLabel: "Отозвать устройство",
                  danger: true
                })
                if (!ok) return
              }
              setBusy(true)
              deleteDevice(device.id)
                .then(() =>
                  setDevices(current =>
                    current.filter(item => item.id !== device.id)
                  )
                )
                .catch(error => setMessage(
                  error instanceof Error
                    ? error.message
                    : "Не удалось убрать устройство."
                ))
                .finally(() => setBusy(false))
            }}
          >
            {device.access ? "Отозвать" : "Убрать из списка"}
          </button>
        </div>
      ))}

      {!devices.length && !message && (
        <p className="muted">
          Список пуст: устройство зарегистрируется при ближайшей
          синхронизации.
        </p>
      )}

      {message && <p className="error">{message}</p>}

      <button
        className="outlined"
        disabled={disabled || busy}
        onClick={() => void refresh(true)}
      >
        <RefreshCw size={16} />
        Обновить список
      </button>
    </>
  )
}
