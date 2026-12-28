// Отпечаток обёрток пароля/recovery, которые владелец признал своими.
// Без секретов: только для сравнения после перезапуска.
import type { Envelope } from "./crypto"

const keyOf = (e: Envelope) => "muninn.wraps." + e.vaultId
const print = (e: Envelope) =>
  JSON.stringify([e.salt, e.kdf, e.passwordBox, e.recoveryBox])

export const wrapsDiffer = (a: Envelope, b: Envelope) => print(a) !== print(b)

export function trustWraps(e: Envelope): void {
  try { localStorage.setItem(keyOf(e), print(e)) } catch { /* без памяти */ }
}

// true: заголовок отличается от признанного на этом устройстве.
export function checkWraps(e: Envelope): boolean {
  try {
    const known = localStorage.getItem(keyOf(e))
    if (known === null) { trustWraps(e); return false }
    return known !== print(e)
  } catch { return false }
}
