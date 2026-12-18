export { cloudStorage as storage } from "./cloud-storage"

export async function requestPersistence(): Promise<boolean> {
  // Cloud Only: база заметок в браузере не хранится,
  // постоянное локальное хранение не запрашиваем.
  return false
}
