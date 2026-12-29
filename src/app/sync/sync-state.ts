import { logDiag } from "../../core/diag-log"

// Содержит только неопределённые результаты публикаций. Известный
// ответ сервера или чтение нового head завершают соответствующую попытку.
export class PublicationTracker {
  private readonly uncertain = new Map<string, number>()
  remember(id: string, generation: number) {
    this.uncertain.set(id, generation)
    // При переполнении неизвестная публикация пойдёт через обычный
    // трёхсторонний merge, а не через оптимистичный путь.
    if (this.uncertain.size > 64) {
      const oldest = this.uncertain.keys().next().value
      if (oldest !== undefined) this.uncertain.delete(oldest)
    }
  }
  observe(id: string, generation: number) {
    const mine = this.uncertain.get(id) === generation
    for (const [key, gen] of this.uncertain) {
      if (gen <= generation) this.uncertain.delete(key)
    }
    return mine
  }
}

export function storageFailure(error: unknown) {
  const name = error instanceof Error || error instanceof DOMException ? error.name : ""
  switch (name) {
    case "QuotaExceededError": return "QUOTA_EXCEEDED"
    case "SecurityError": case "InvalidStateError": case "NotAllowedError": return "STORAGE_UNAVAILABLE"
    case "TransactionInactiveError": case "AbortError": return "TRANSACTION_ABORTED"
    case "DataError": case "DataCloneError": case "SyntaxError": return "INVALID_SNAPSHOT"
    default: return "UNKNOWN"
  }
}
export function reportStorageFailure(operation: "save" | "clear" | "refresh", error: unknown) {
  const code = storageFailure(error)
  // Не журналируем исключение: оно может содержать текст заметки.
  logDiag("error", `Очередь: ${operation} / ${code}`)
  const advice = code === "QUOTA_EXCEEDED" ? "Освободите место."
    : code === "STORAGE_UNAVAILABLE" ? "Разрешите хранение данных в браузере."
    : "Не закрывайте приложение до синхронизации."
  return `Не удалось сохранить на устройстве. ${advice} (${code})`
}
