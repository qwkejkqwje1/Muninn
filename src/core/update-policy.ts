// Автообновление PWA (0.6.20, расширено в 1.0.3 после залипания
// браузера владельца на 0.1.2). Новая версия применяется сама с
// перезагрузкой, пока владелец в этой вкладке ничего не трогал:
// несохранённого ввода в нетронутой вкладке нет. Как только было
// действие (клик, клавиша, прокрутка) — только баннер: перезагружать
// вкладку с несохранённой заметкой нельзя.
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
  void openedAt
  if (
    lastAutoUpdateAt !== null &&
    now - lastAutoUpdateAt < AUTO_UPDATE_COOLDOWN_MS
  ) {
    return false
  }
  return true
}
