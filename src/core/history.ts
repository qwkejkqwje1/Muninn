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
//
// 1.0.15: перекос часов устройств не ломает правила выше.
//   - settle считается от времени persist версии (persistedAt),
//     а не от updated: часы позади на устройстве правки не делают
//     каждую промежуточную версию «устоявшейся»;
//   - at/persistedAt/sup клампятся к now: версия с часами впереди
//     не сортируется в конец списка и не вытесняет настоящую
//     историю, а контрольная точка от будущего at не срабатывает;
//   - без force в историю попадает не больше одной записи за
//     SETTLE_MS на заметку (spacing от sup): даже если settle
//     обманут перекосом, история не плодится всплеском;
//   - родители слияния и проигравшая версия конфликта форсятся
//     через forceHistory/withForcedHistory независимо от settle
//     и spacing — иначе откатиться после слияния некуда, если обе
//     версии моложе 10 минут.

export interface VersionEntry {
  objectId: string
  hash: string
  // Когда эта версия была записана (поле updated заметки).
  at: number
  // Когда версия попала в историю (была заменена новой). Нужен
  // для контрольных точек: считаем 10 минут от последней записи в
  // историю, а не от возраста версии. Опционально для старых данных.
  sup?: number
  // 1.0.15: когда версия была опубликована (persist), по часам
  // публиковавшего устройства. От него считается settle. Поле
  // аддитивное: старый клиент запись с ним сохраняет как есть,
  // sanitizeHistory лишнее поле не режет.
  persistedAt?: number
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

// Часы впереди: время из будущего прижимаем к now. Иначе запись
// навсегда последняя в сортировке, вытесняет настоящие версии при
// обрезке до MAX_VERSIONS и даёт ложную контрольную точку.
const clampAt = (value: number, now: number) => Math.min(value, now)

function clampedEntry(entry: VersionEntry, now: number): VersionEntry {
  const at = clampAt(entry.at, now)
  const sup = entry.sup === undefined ? undefined : clampAt(entry.sup, now)
  const persistedAt = entry.persistedAt === undefined
    ? undefined
    : clampAt(entry.persistedAt, now)
  if (at === entry.at && sup === entry.sup &&
      persistedAt === entry.persistedAt) {
    return entry
  }
  return {
    ...entry, at,
    ...(sup === undefined ? {} : { sup }),
    ...(persistedAt === undefined ? {} : { persistedAt })
  }
}

// Сортировка по at, дедуп по objectId и по hash (тот же контент,
// перезалитый другим объектом, — одна версия; остаётся ранняя),
// кламп времён к now, обрезка до MAX_VERSIONS. Манифест мог прийти
// от клиента с перекошенными часами или дублями — чиним при чтении
// и при каждой записи, а не тащим дальше.
export function normalizeHistory(
  list: readonly VersionEntry[], now: number
): VersionEntry[] {
  const sorted = list
    .map(entry => clampedEntry(entry, now))
    .sort((a, b) => a.at - b.at || (a.sup ?? a.at) - (b.sup ?? b.at))
  const seenObjects = new Set<string>()
  const seenHashes = new Set<string>()
  const out: VersionEntry[] = []
  for (const entry of sorted) {
    if (seenObjects.has(entry.objectId) || seenHashes.has(entry.hash)) {
      continue
    }
    seenObjects.add(entry.objectId)
    seenHashes.add(entry.hash)
    out.push(entry)
  }
  return out.slice(-MAX_VERSIONS)
}

export function nextHistory(
  previous: VersionEntry[] | undefined,
  candidate: VersionEntry,
  now: number,
  force = false
): VersionEntry[] {
  const list = normalizeHistory(previous ?? [], now)
  const last = list[list.length - 1]

  if (list.some(entry =>
    entry.objectId === candidate.objectId || entry.hash === candidate.hash
  )) {
    return list
  }

  const at = clampAt(candidate.at, now)
  // Settle — от persist версии, а не от updated: updated ставит
  // устройство правки своими часами, persist — момент, когда
  // версия реально стала текущей в облаке. Старые записи без
  // persistedAt: прежняя база at (уже клампнутая).
  const basis = clampAt(candidate.persistedAt ?? candidate.at, now)
  const settled = now - basis >= SETTLE_MS
  const lastSup = last ? clampAt(last.sup ?? last.at, now) : undefined
  const checkpoint = lastSup !== undefined && at - lastSup >= SETTLE_MS
  // Spacing: не больше одной не-force записи за SETTLE_MS. Устоявшаяся
  // в обычном потоке версия этому не противоречит (предыдущая запись
  // в историю была, когда кандидат стал текущим, то есть ≥ SETTLE_MS
  // назад), а всплеск от часов позади историю не плодит и настоящие
  // версии не вытесняет.
  const spaced = lastSup === undefined || now - lastSup >= SETTLE_MS

  if (!force && (!spaced || (!settled && !checkpoint))) return list

  return normalizeHistory(
    [...list, { ...clampedEntry(candidate, now), sup: now }], now)
}

// Принудительно положить версию в историю независимо от settle и
// spacing: родители слияния и проигравшая версия конфликта.
// Дедуп и кламп времён сохраняются.
export function forceHistory(
  previous: VersionEntry[] | undefined,
  candidate: VersionEntry,
  now: number
): VersionEntry[] {
  return nextHistory(previous, candidate, now, true)
}

// То же для всей карты истории: возвращает новую карту, исходную
// не мутирует. Точка вызова — перед публикацией результата слияния
// поверх удалённой базы: оба родителя (запись из base.noteObjects и
// из remote.state.noteObjects) форсятся в history базы публикации,
// persistV2 перенесёт её в манифест как есть.
export function withForcedHistory(
  history: Record<string, VersionEntry[]> | undefined,
  noteId: string,
  candidates: readonly VersionEntry[],
  now: number
): Record<string, VersionEntry[]> {
  let list = history?.[noteId]
  for (const candidate of candidates) {
    list = forceHistory(list, candidate, now)
  }
  return { ...history, ...(list?.length ? { [noteId]: list } : {}) }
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
    (e.persistedAt === undefined || Number.isFinite(e.persistedAt)) &&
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
// 1.0.15: список сортируется, дедуплицируется и клампится к now
// (normalizeHistory) — манифест от устройства с часами впереди
// не вытесняет историю при первой же обрезке.
export function sanitizeHistory(
  raw: unknown,
  noteIds: Set<string>,
  now: number = Date.now()
): Record<string, VersionEntry[]> {
  const out: Record<string, VersionEntry[]> = {}
  if (!raw || typeof raw !== "object") return out

  for (const [noteId, list] of Object.entries(raw)) {
    if (!noteIds.has(noteId) || !Array.isArray(list)) continue
    const clean = normalizeHistory(list.filter(isVersionEntry), now)
    if (clean.length) out[noteId] = clean
  }
  return out
}
