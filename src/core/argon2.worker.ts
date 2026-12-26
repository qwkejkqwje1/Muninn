import { argon2idAsync } from "@noble/hashes/argon2.js"

// 0.7: Argon2id вне главного потока — вход не замораживает интерфейс.
// Пароль приходит только в этот воркер того же origin, наружу
// возвращается выведенный ключ; формат хранилища не меняется.
interface Request {
  id: number
  password: string
  salt: ArrayBuffer
  m: number
  t: number
  p: number
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, password, salt, m, t, p } = event.data
  try {
    const derived = await argon2idAsync(
      new TextEncoder().encode(password),
      new Uint8Array(salt),
      { m, t, p, dkLen: 32 }
    )
    const buffer = derived.buffer.slice(
      derived.byteOffset, derived.byteOffset + derived.byteLength
    ) as ArrayBuffer
    derived.fill(0)
    ;(self as unknown as Worker).postMessage({ id, ok: true, buffer }, [buffer])
  } catch (error) {
    ;(self as unknown as Worker).postMessage({
      id,
      ok: false,
      message: error instanceof Error ? error.message : "Argon2 failed"
    })
  }
}
