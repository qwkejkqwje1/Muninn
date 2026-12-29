import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate"

export const MAX_RESTORE_BYTES = 512 * 1024 * 1024
export const archiveLimits = {
  input: MAX_RESTORE_BYTES, entries: 100000,
  entry: MAX_RESTORE_BYTES, expanded: MAX_RESTORE_BYTES
}
export class BackupLimit extends Error {}
export function checkInput(size: number) {
  if (size > MAX_RESTORE_BYTES) throw new BackupLimit("Архив превышает 512 МиБ.")
}

// Один и тот же потоковый разбор в браузерном Worker и тестах. Бюджет
// считается по фактическим байтам, а не по полям заголовка архива.
export function archiveReader(limits = archiveLimits) {
  let count = 0, total = 0, pending = 0, input = 0
  const entries: Record<string, Uint8Array> = Object.create(null)
  const names = new Set<string>()
  const unzip = new Unzip(file => {
    if (++count > limits.entries) throw new BackupLimit("Слишком много файлов в архиве.")
    if (names.has(file.name)) throw new BackupLimit("В копии повторяется имя файла.")
    names.add(file.name)
    pending++
    let size = 0
    const parts: Uint8Array[] = []
    file.ondata = (error, chunk, final) => {
      if (error) throw error
      if (chunk?.length) {
        size += chunk.length
        total += chunk.length
        if (size > limits.entry || total > limits.expanded) {
          throw new BackupLimit("Превышен лимит распакованных данных.")
        }
        parts.push(chunk)
      }
      if (final) {
        const value = new Uint8Array(size)
        let at = 0
        for (const part of parts) { value.set(part, at); at += part.length }
        parts.length = 0
        entries[file.name] = value
        pending--
      }
    }
    file.start()
  })
  unzip.register(UnzipPassThrough)
  unzip.register(UnzipInflate)
  return (bytes: Uint8Array, final: boolean) => {
    input += bytes.byteLength
    if (input > limits.input) throw new BackupLimit("Превышен лимит входного архива.")
    unzip.push(bytes, final)
    if (final && pending) throw new Error("Незавершённая запись ZIP")
    return entries
  }
}
