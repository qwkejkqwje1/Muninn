// Вкладки открытых заметок (десктоп): чистый список id, активная —
// та, что открыта в редакторе. Логика вынесена из App, чтобы
// тестировалась без браузера.

export const MAX_TABS = 20

/** Открыть заметку вкладкой: существующая не дублируется, новая — в конец. */
export function openTab(ids: readonly string[], id: string): string[] {
  if (ids.includes(id)) return [...ids]
  return [...ids, id].slice(-MAX_TABS)
}

/**
 * Закрыть вкладку. Если закрывалась активная, активной становится
 * соседняя справа, иначе слева; если вкладок не осталось — null.
 */
export function closeTab(
  ids: readonly string[],
  activeId: string | null,
  closingId: string
): { ids: string[]; activeId: string | null } {
  const index = ids.indexOf(closingId)
  if (index === -1) return { ids: [...ids], activeId }
  const next = ids.filter(id => id !== closingId)
  if (activeId !== closingId) return { ids: next, activeId }
  return { ids: next, activeId: next[index] ?? next[index - 1] ?? null }
}

/** Убрать вкладки заметок, которых больше нет (удалены навсегда). */
export function pruneTabs(
  ids: readonly string[],
  existing: ReadonlySet<string>,
  keepId?: string | null
): string[] {
  return ids.filter(id => existing.has(id) || id === keepId)
}

/** Ключ позиции прокрутки списка: раздел + папка. */
export const scrollKey = (page: string, folder: string) =>
  page + "|" + folder
