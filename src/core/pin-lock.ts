// 1.0.32 (В3): необязательная PIN-блокировка доверенного
// устройства. Это защита от случайного взгляда/рук в открытом
// браузере, а не криптография: ключ хранилища по-прежнему в
// IndexedDB, PIN хранится только хэшем с солью на устройстве.
// По умолчанию выключена — поведение доверенного устройства
// не меняется, пока владелец сам не задаст PIN.

const KEY = "muninn.pinLock"
const MINUTES_KEY = "muninn.pinLockMinutes"

export interface PinRecord {
  salt: string
  hash: string
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(b => b.toString(16).padStart(2, "0")).join("")
}

export async function hashPin(pin: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(salt + ":" + pin)
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)))
}

export function loadPinRecord(): PinRecord | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PinRecord>
    return typeof parsed.salt === "string" &&
      typeof parsed.hash === "string"
      ? { salt: parsed.salt, hash: parsed.hash }
      : null
  } catch {
    return null
  }
}

export async function setPin(pin: string): Promise<void> {
  if (!/^\d{4,8}$/.test(pin))
    throw new Error("PIN — от 4 до 8 цифр.")
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)))
  const record: PinRecord = { salt, hash: await hashPin(pin, salt) }
  localStorage.setItem(KEY, JSON.stringify(record))
}

export function clearPin(): void {
  localStorage.removeItem(KEY)
  localStorage.removeItem(MINUTES_KEY)
}

export async function verifyPin(pin: string): Promise<boolean> {
  const record = loadPinRecord()
  if (!record) return false
  return await hashPin(pin, record.salt) === record.hash
}

// Автоблокировка PIN-ом по бездействию, минуты; 0 — выключена.
export function pinLockMinutes(): number {
  const value = Number(localStorage.getItem(MINUTES_KEY) ?? 0)
  return [0, 1, 5, 15, 30, 60].includes(value) ? value : 0
}

export function setPinLockMinutes(minutes: number): void {
  localStorage.setItem(MINUTES_KEY, String(minutes))
}
