// История версий заметки.
//
// Каждая правка и так создаёт новый неизменяемый объект заметки;
// история — это список ссылок на прежние объекты в зашифрованном
// манифесте. Сервер видит только число объектов, не содержимое.
//
// Автосохранение срабатывает каждые 700 мс, поэтому хранить каждую
// промежуточную версию нельзя. Правила:
//   1. версия, которая простояла без изменений ≥ SETTLE_MS, —
//      «устоявшаяся» и сохраняется;
//   2. внутри долгой сессии правки раз в SETTLE_MS остаётся
//      контрольная точка (отсчёт от последней записи в историю),
//      чтобы можно было откатиться на час назад;
//   3. перед восстановлением версии текущее состояние сохраняется
//      принудительно (markCheckpoint), чтобы откат был обратим;
//   4. не больше MAX_VERSIONS на заметку, старые вытесняются.
// Вытесненные объекты становятся сиротами и уходят при ручной
// сборке мусора, как и раньше.

export interface VersionEntry {
  objectId: string
  hash: string
  // Когда эта версия была записана (поле updated заметки).
  at: number
  // Когда версия попала в историю (была заменена новой). Нужен
  // для контрольных точек: считаем 10 минут от последней записи в
  // историю, а не от возраста версии. Опционально для старых данных.
  sup?: number
  // Объекты вложений и миниатюр, на которые ссылается версия:
  // сборка мусора обязана их сохранить.
  refs: string[]
}

export const SETTLE_MS = 10 * 60 * 1000
export const MAX_VERSIONS = 30

const checkpoints = new Set<string>()

export function markCheckpoint(noteId: string) {
  checkpoints.add(noteId)
}

export function takeCheckpoint(noteId: string): boolean {
  return checkpoints.delete(noteId)
}

export function nextHistory(
  previous: VersionEntry[] | undefined,
  candidate: VersionEntry,
  now: number,
  force = false
): VersionEntry[] {
  const list = previous ?? []
  const last = list[list.length - 1]

  if (last && last.hash === candidate.hash) return list
  if (list.some(entry => entry.objectId === candidate.objectId)) {
    return list
  }

  const settled = now - candidate.at >= SETTLE_MS
  const checkpoint = Boolean(last) &&
    candidate.at - (last.sup ?? last.at) >= SETTLE_MS

  if (!force && !settled && !checkpoint) return list

  return [...list, { ...candidate, sup: now }]
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_VERSIONS)
}

export function historyObjectIds(
  history: Record<string, VersionEntry[]> | undefined
): string[] {
  const ids: string[] = []
  for (const list of Object.values(history ?? {})) {
    for (const entry of list) {
      ids.push(entry.objectId, ...entry.refs)
    }
  }
  return ids
}

const isVersionEntry = (value: unknown): value is VersionEntry => {
  const e = value as VersionEntry
  return Boolean(e) && typeof e.objectId === "string" &&
    typeof e.hash === "string" &&
    Number.isFinite(e.at) &&
    (e.sup === undefined || Number.isFinite(e.sup)) &&
    Array.isArray(e.refs) &&
    e.refs.every((r: unknown) => typeof r === "string")
}

// Сколько записей истории живых заметок отбросит sanitizeHistory
// из-за повреждения (чужие заметки и обрезка по пределу не в счёт).
export function countDamagedVersions(
  raw: unknown, noteIds: Set<string>
): number {
  if (!raw || typeof raw !== "object") return 0
  let damaged = 0
  for (const [noteId, list] of Object.entries(raw)) {
    if (!noteIds.has(noteId)) continue
    damaged += Array.isArray(list)
      ? list.filter(e => !isVersionEntry(e)).length
      : 1
  }
  return damaged
}

// Только записи, структурно похожие на VersionEntry: манифест
// расшифрован нашим ключом, но формат всё равно проверяем.
export function sanitizeHistory(
  raw: unknown,
  noteIds: Set<string>
): Record<string, VersionEntry[]> {
  const out: Record<string, VersionEntry[]> = {}
  if (!raw || typeof raw !== "object") return out

  for (const [noteId, list] of Object.entries(raw)) {
    if (!noteIds.has(noteId) || !Array.isArray(list)) continue
    const clean = list.filter(isVersionEntry)
    if (clean.length) out[noteId] = clean.slice(-MAX_VERSIONS)
  }
  return out
}
