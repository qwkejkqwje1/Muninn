import { archiveReader, BackupLimit, checkInput } from "./backup-archive"

type Entries = Record<string, Uint8Array>
export async function unzipChunked(bytes: Uint8Array,
  progress?: (stage: string, done: number, total: number) => void,
  signal?: AbortSignal): Promise<Entries> {
  checkInput(bytes.byteLength)
  signal?.throwIfAborted()
  if (!bytes.length) throw new Error("Пустой файл")
  const step = 128 * 1024
  if (typeof Worker === "undefined") {
    const push = archiveReader()
    for (let at = 0; at < bytes.length; at += step) {
      signal?.throwIfAborted()
      const end = Math.min(bytes.length, at + step)
      const result = push(bytes.subarray(at, end), end === bytes.length)
      progress?.("Распаковка архива", end, bytes.length)
      if (end === bytes.length) return result
      if (end % (4 * 1024 * 1024) === 0) await new Promise(r => setTimeout(r))
    }
    throw new Error("Архив не прочитан")
  }
  // Не передаём сам исходный буфер: он нужен повторной попытке ввода пароля.
  const worker = new Worker(new URL("../backup.worker.ts", import.meta.url), { type: "module" })
  let cancel: (() => void) | undefined
  try {
    return await new Promise<Entries>((resolve, reject) => {
      cancel = () => reject(new DOMException("Проверка отменена", "AbortError"))
      signal?.addEventListener("abort", cancel, { once: true })
      let offset = 0
      function send() {
        const end = Math.min(bytes.length, offset + step)
        const part = bytes.slice(offset, end)
        offset = end
        worker.postMessage({ bytes: part, final: end === bytes.length }, [part.buffer])
      }
      worker.onerror = worker.onmessageerror = () => reject(new Error("Ошибка распаковки"))
      worker.onmessage = ({ data }) => {
        try {
          if (data.error) { reject(new BackupLimit(data.error)); return }
          progress?.("Распаковка архива", offset, bytes.length)
          if (data.next) send()
          else resolve(Object.assign(Object.create(null), data.entries))
        } catch (e) { reject(e) }
      }
      send()
    })
  } finally {
    worker.terminate()
    if (cancel) signal?.removeEventListener("abort", cancel)
  }
}
