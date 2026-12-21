// Автообновление PWA — только при открытии приложения (0.6.19).
// Новая версия, найденная в первые секунды после запуска и до того,
// как владелец начал что-то делать, применяется сама с перезагрузкой.
// Обновление, появившееся посреди работы, по-прежнему показывает
// баннер: перезагружать вкладку с несохранённой заметкой нельзя.
export const AUTO_UPDATE_WINDOW_MS = 30_000
// Защита от цикла перезагрузок, если service worker по какой-то
// причине остался в waiting и после автообновления.
export const AUTO_UPDATE_COOLDOWN_MS = 120_000

export interface AutoUpdateInput {
  now: number
  openedAt: number
  interacted: boolean
  lastAutoUpdateAt: number | null
}

export function shouldAutoUpdate({
  now,
  openedAt,
  interacted,
  lastAutoUpdateAt
}: AutoUpdateInput): boolean {
  if (interacted) return false
  if (now - openedAt > AUTO_UPDATE_WINDOW_MS) return false
  if (
    lastAutoUpdateAt !== null &&
    now - lastAutoUpdateAt < AUTO_UPDATE_COOLDOWN_MS
  ) {
    return false
  }
  return true
}
