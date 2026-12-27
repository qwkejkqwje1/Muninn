// Автообновление PWA (0.6.20, расширено в 1.0.3 после залипания
// браузера владельца на 0.1.2). Новая версия применяется сама с
// перезагрузкой, пока владелец в этой вкладке ничего не трогал:
// несохранённого ввода в нетронутой вкладке нет. Как только было
// действие (клик, клавиша, прокрутка) — только баннер: перезагружать
// вкладку с несохранённой заметкой нельзя. То же с несохранённым
// текстом быстрого ввода (1.0.4): клиппер мог передать вырезку в
// нетронутую вкладку через BroadcastChannel, и автообновление
// стёрло бы её перезагрузкой.
export const AUTO_UPDATE_WINDOW_MS = 30_000
// Защита от цикла перезагрузок, если service worker по какой-то
// причине остался в waiting и после автообновления.
export const AUTO_UPDATE_COOLDOWN_MS = 120_000

// Несохранённый текст быстрого ввода: быстрый ввод живёт в
// Workspace, баннер обновления — в main, поэтому флаг общий
// модульный, с подпиской на изменения.
let unsavedQuickInput = false
const unsavedQuickInputListeners = new Set<() => void>()

export function setUnsavedQuickInput(value: boolean) {
  if (unsavedQuickInput === value) return
  unsavedQuickInput = value
  for (const listener of unsavedQuickInputListeners) listener()
}

export function hasUnsavedQuickInput(): boolean {
  return unsavedQuickInput
}

export function subscribeUnsavedQuickInput(
  listener: () => void
): () => void {
  unsavedQuickInputListeners.add(listener)
  return () => {
    unsavedQuickInputListeners.delete(listener)
  }
}

export interface AutoUpdateInput {
  now: number
  openedAt: number
  interacted: boolean
  hasUnsavedQuickInput?: boolean
  lastAutoUpdateAt: number | null
}

export function shouldAutoUpdate({
  now,
  openedAt,
  interacted,
  hasUnsavedQuickInput: unsavedQuickInput,
  lastAutoUpdateAt
}: AutoUpdateInput): boolean {
  if (interacted) return false
  if (unsavedQuickInput) return false
  void openedAt
  if (
    lastAutoUpdateAt !== null &&
    now - lastAutoUpdateAt < AUTO_UPDATE_COOLDOWN_MS
  ) {
    return false
  }
  return true
}
