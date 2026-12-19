// Идентичность устройства (0.3.0, Huginn). Id и имя живут в
// localStorage этого браузера; на сервер имя уходит только при
// регистрации устройства и видно серверу — поэтому по умолчанию
// оно нейтральное, без модели и владельца.

export interface DeviceIdentity {
  id: string
  name: string
}

const IDENTITY_KEY = "muninn.device"
const REGISTERED_KEY = "muninn.device.registeredAt"

export function deviceIdentity(): DeviceIdentity {
  try {
    const raw = localStorage.getItem(IDENTITY_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeviceIdentity>
      if (
        typeof parsed.id === "string" &&
        typeof parsed.name === "string" &&
        parsed.name.trim()
      ) {
        return { id: parsed.id, name: parsed.name }
      }
    }
  } catch {
    // Повреждённая запись не должна мешать работе.
  }

  const id = crypto.randomUUID()
  const identity = {
    id,
    name: "Устройство " + id.slice(0, 4).toUpperCase()
  }

  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity))
  } catch {
    // Без localStorage устройство просто не запомнится.
  }

  return identity
}

export function renameDevice(name: string): DeviceIdentity {
  const identity = {
    id: deviceIdentity().id,
    name: name.trim().slice(0, 80)
  }

  try {
    localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity))
    // Новое имя стоит отправить на сервер при ближайшей регистрации.
    localStorage.removeItem(REGISTERED_KEY)
  } catch {
    // См. выше.
  }

  return identity
}

// Регистрация не чаще раза в час: last_seen — ориентир, а не
// телеметрия каждой синхронизации.
export function shouldRegisterDevice(now = Date.now()): boolean {
  try {
    const last = Number(localStorage.getItem(REGISTERED_KEY) ?? 0)
    return !last || now - last >= 60 * 60 * 1000
  } catch {
    return true
  }
}

export function markDeviceRegistered(now = Date.now()) {
  try {
    localStorage.setItem(REGISTERED_KEY, String(now))
  } catch {
    // См. выше.
  }
}
