import { mergeText } from "./merge-text"
import type { Note } from "./models"
import { stripTaskMarkers } from "./tasks"

// Трёхстороннее слияние заметок (0.3.0, Huginn). Сначала сравнение
// по хэшу payload, при расхождении с двух сторон — по полям: base — хэши на момент последней синхронизации
// (session.v2.noteObjects), local — хэши текущих локальных
// payload, remote — хэши из удалённого манифеста.

export interface NoteConflict {
  noteId: string
  local: Note
  remote: Note
  // Подпись пары версий: выбор владельца переживает повторный 409,
  // пока обе версии не изменились.
  signature: string
}

export interface MergeResult {
  merged: Note[]
  conflicts: NoteConflict[]
  // 1.0.15: заметки, собранные слиянием полей из двух родителей
  // (не «одна сторона не меняла»). Оба родителя такой заметки
  // вызывающий форсит в историю (history.withForcedHistory),
  // иначе при возрасте родителей младше settle откатиться после
  // слияния некуда. Поле аддитивное, старые потребители игнорируют;
  // mergeNotes всегда заполняет, опциональность — для ручных
  // конструкторов результата в тестах.
  combined?: string[]
}

export type ConflictChoice = "local" | "remote" | "both"
export type ConflictChoices = Record<string, ConflictChoice>

// Смысловое равенство версий (0.6.44, расширено в 0.6.45):
// хэш payload включает updated и служебные поля, поэтому одно
// и то же содержимое, сохранённое на двух устройствах,
// давало ложный конфликт с идентичными версиями на экране.
// 0.6.44 не хватило: висящие конфликты живут в офлайн-очереди
// (локальный vault + база), при старте слияние пересчитывается,
// но невидимые владельцу различия всё ещё считались правкой:
// CRLF против LF, хвостовые пробелы/перевод строки, папка
// «Входящие» против пустой, регистр/пробелы тегов, OCR-текст
// только на одном устройстве, created. Всё это — не конфликт.
const normBody = (body: string) =>
  stripTaskMarkers(body)
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n+$/, "")

const normFolder = (folder: string) => {
  // Регистр, пробелы вокруг сегментов и двойные слэши — не правка
  // владельца: массовое сохранение 23.12 дало folder=200 различий
  // при одинаковом на вид пути. Отображаемое имя при этом берётся
  // у более свежей версии, сравнение — только смысловое.
  const clean = folder
    .split("/")
    .map(part => part.trim().toLowerCase())
    .filter(Boolean)
    .join("/")
  return clean === "входящие" ? "" : clean
}

const normTags = (tags: string[]) =>
  [...new Set(tags.map(t => t.trim().toLowerCase()).filter(Boolean))].sort()

type Attachment = {
  id: string
  hash?: string
  objectId?: string
  data?: string
}

// Содержимое вложения с тем же id. Хэш считается от содержимого и
// надёжнее objectId: после перезаливки объект другой, а файл тот же.
// Отсутствие хэша — ленивая загрузка, а не правка.
function sameAttachment(a: Attachment, b: Attachment): boolean {
  if (a.data && b.data) return a.data === b.data
  if (a.hash && b.hash) return a.hash === b.hash
  if (a.objectId && b.objectId) return a.objectId === b.objectId
  return true
}

// Порядок вложений — часть правки владельца (перестановка картинок в
// редакторе). Содержимое сравнивается по id, порядок — по позиции.
function sameAttachmentOrder(
  a: readonly Attachment[] = [],
  b: readonly Attachment[] = []
): boolean {
  return a.length === b.length &&
    a.every((item, i) => b[i]?.id === item.id)
}

function sameAttachments(
  a: readonly Attachment[] = [],
  b: readonly Attachment[] = [],
  // compareOrder: перестановка тех же вложений — тоже правка
  // владельца. Без неё слияние не замечало бы, что одна сторона
  // переставила картинки, и тихо брало порядок другой.
  compareOrder = false
): boolean {
  if (a.length !== b.length) return false
  if (compareOrder && !sameAttachmentOrder(a, b)) return false
  return a.every(item => {
    const other = b.find(entry => entry.id === item.id)
    return Boolean(other && sameAttachment(item, other))
  })
}

// Правка владельца — это изменение одного из этих полей. OCR сюда
// не входит намеренно: это производные данные, движок на разных
// устройствах читает одну картинку по-разному. Служебные updated,
// created, ссылки на объекты и миниатюры — тоже не правка.
const FIELDS = {
  title: (a: Note, b: Note) => a.title.trim() === b.title.trim(),
  body: (a: Note, b: Note) =>
    a.body === b.body || normBody(a.body) === normBody(b.body),
  folder: (a: Note, b: Note) =>
    normFolder(a.folder) === normFolder(b.folder),
  tags: (a: Note, b: Note) =>
    normTags(a.tags).join("\n") === normTags(b.tags).join("\n"),
  images: (a: Note, b: Note) => sameAttachments(a.images, b.images, true),
  files: (a: Note, b: Note) => sameAttachments(a.files, b.files, true),
  color: (a: Note, b: Note) => a.color === b.color,
  pinned: (a: Note, b: Note) => a.pinned === b.pinned,
  archived: (a: Note, b: Note) => a.archived === b.archived,
  deleted: (a: Note, b: Note) => a.deleted === b.deleted,
  pattern: (a: Note, b: Note) => a.pattern === b.pattern,
  remindAt: (a: Note, b: Note) => a.remindAt === b.remindAt
} satisfies Partial<Record<keyof Note, (a: Note, b: Note) => boolean>>

type Field = keyof typeof FIELDS
const FIELD_NAMES = Object.keys(FIELDS) as Field[]

// Поля, которыми версии реально различаются (только имена,
// без содержимого) — для диагностического журнала.
export function noteDiffFields(a: Note, b: Note): Field[] {
  return FIELD_NAMES.filter(field => !FIELDS[field](a, b))
}

// OCR и ссылки на объекты есть не у каждой стороны: недостающее
// берём из второй, если это та же картинка или тот же файл.
function fillAttachments<T extends Attachment>(
  items: T[], from: readonly T[] = []
): T[] {
  return items.map(item => {
    const other = from.find(entry => entry.id === item.id)
    if (!other || !sameAttachment(item, other)) return item
    const merged = { ...item } as Record<string, unknown>
    for (const [key, value] of Object.entries(other)) {
      // Пустой OCR («текста нет») уступает найденному тексту.
      if (merged[key] === undefined || (key === "ocr" && !merged[key])) {
        merged[key] = value ?? merged[key]
      }
    }
    return merged as T
  })
}

// Лимиты схемы заметки (models.ts): слияние не должно собирать
// заметку, которую потом не примет zod при сохранении.
const MAX_BODY = 1_000_000
const MAX_TAGS = 100
const MAX_ATTACHMENTS = 10

// Трёхстороннее слияние списка по ключу элемента (волна A1):
// результат — remote минус локальные удаления (было в base, нет в
// local) плюс локальные добавления (есть в local, не было в base),
// порядок remote, затем добавления в локальном порядке. Тот же
// ключ с разным содержимым с двух сторон, правка против удаления
// или результат длиннее limit — null. Без base — объединение по
// ключу. combine собирает элемент из двух версий одного ключа
// (например, недостающий OCR вложения).
export function mergeList<T>(
  base: readonly T[] | undefined,
  local: readonly T[],
  remote: readonly T[],
  keyOf: (item: T) => string,
  sameItem: (a: T, b: T) => boolean,
  options: {
    limit?: number
    combine?: (local: T, remote: T) => T
  } = {}
): T[] | null {
  const limit = options.limit ?? Infinity
  if (local.length > limit || remote.length > limit) return null
  const baseByKey = new Map((base ?? []).map(item => [keyOf(item), item]))
  const localByKey = new Map(local.map(item => [keyOf(item), item]))
  const remoteByKey = new Map(remote.map(item => [keyOf(item), item]))

  // Порядок общих элементов: если его меняла одна сторона, итог
  // идёт в её порядке. Обе переставили по-разному — конфликт, а не
  // тихой выбор более поздней версии.
  const baseKeys = (base ?? []).map(keyOf)
    .filter(k => localByKey.has(k) && remoteByKey.has(k))
  const localKeys = local.map(keyOf).filter(k => baseByKey.has(k))
  const remoteKeys = remote.map(keyOf).filter(k => baseByKey.has(k))
  const sameOrder = (x: string[], y: string[]) =>
    x.length === y.length && x.every((k, i) => k === y[i])
  const localReordered = !sameOrder(localKeys, baseKeys)
  const remoteReordered = !sameOrder(remoteKeys, baseKeys)
  if (localReordered && remoteReordered &&
      !sameOrder(localKeys, remoteKeys)) return null
  // Чей порядок берём: сторона, переставившая элементы. Если обе
  // не трогали или переставили одинаково — remote.
  const orderSource = localReordered ? local : remote

  const result: T[] = []
  const seen = new Set<string>()
  // Идём в порядке orderSource, затем добавляем элементы, которых в
  // нём нет, в порядке другой стороны.
  const primary = orderSource === local ? local : remote
  const secondary = orderSource === local ? remote : local
  const primaryByKey = orderSource === local ? localByKey : remoteByKey
  const secondaryByKey = orderSource === local ? remoteByKey : localByKey
  for (const item of primary) {
    const key = keyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    const otherItem = secondaryByKey.get(key)
    if (otherItem) {
      if (!sameItem(item, otherItem)) return null
      result.push(options.combine
        ? (orderSource === local
          ? options.combine(item, otherItem)
          : options.combine(otherItem, item))
        : item)
    } else if (base && baseByKey.has(key)) {
      // Другая сторона удалила элемент, эту сторону он не интересует:
      // удаление побеждает, если элемент не меняли.
      if (!sameItem(item, baseByKey.get(key)!)) return null
    } else {
      result.push(item)
    }
  }
  for (const item of secondary) {
    const key = keyOf(item)
    if (seen.has(key)) continue
    seen.add(key)
    if (base && baseByKey.has(key)) {
      // Primary удалила элемент; правка против удаления — конфликт.
      if (!sameItem(item, baseByKey.get(key)!)) return null
    } else {
      result.push(item)
    }
  }
  return result.length > limit ? null : result
}

const tagKey = (tag: string) => tag.trim().toLowerCase()

// Теги: remote + локальные добавления − локальные удаления,
// тождество тега — без регистра и пробелов по краям (как normTags),
// написание берётся у той стороны, чья версия тега попала в итог.
// Правка написания против удаления тега конфликтом не считается:
// формула брифа A1 для тегов именно такая.
function mergeTags(
  base: string[] | undefined, local: string[], remote: string[]
): string[] | null {
  return mergeList(base, local, remote, tagKey, () => true, {
    limit: MAX_TAGS
  })
}

// Вложения по id: тот же id с разным содержимым (sameAttachment)
// или список длиннее 10 — null. OCR и ссылки на объекты собираются
// из обеих версий того же вложения и в конфликт не входят.
function mergeAttachments<T extends Attachment>(
  base: readonly T[] | undefined,
  local: readonly T[],
  remote: readonly T[]
): T[] | null {
  return mergeList(base, local, remote, item => item.id, sameAttachment, {
    limit: MAX_ATTACHMENTS,
    combine: (localItem, remoteItem) =>
      fillAttachments(fillAttachments([remoteItem], [localItem]), [remoteItem])[0]
  })
}

export type CombineResult<T> =
  | { merged: true; value: T }
  | { merged: false }

// Слияние одного поля двух версий относительно общего предка
// (волна A1). Семантически равные версии (FIELDS) и поле,
// изменённое одной стороной, ведут себя как в 0.6.46: берётся
// более свежая / изменившая сторона. Изменённое обеими по-разному:
// body — построчно через mergeText, tags/images/files —
// поэлементно через mergeList, остальные поля (title, color,
// folder и пр.) — конфликт. Без предка ничего не сливается:
// reconcile сначала пробует без предка и скачивает его только для
// конфликтов, а объединение списков без предка воскресило бы
// удалённые теги/вложения и предок уже не понадобился бы. newer нужен
// только для выбора сырого написания семантически равного поля
// (папка «Входящие» против пустой и т.п.), по умолчанию local.
export function combineField<K extends Field>(
  field: K,
  base: Note | undefined,
  local: Note,
  remote: Note,
  newer: Note = local
): CombineResult<Note[K]> {
  const same = FIELDS[field]
  if (same(local, remote)) return { merged: true, value: newer[field] }
  if (field === "body" && base) {
    // Сторона, добавившая только маркер задачи, семантически
    // «не изменена», и короткий путь ниже отдал бы чужой body,
    // потеряв id задачи. Если сырой текст изменили обе стороны,
    // сначала пробуем построчное слияние; не сошлось — дальше
    // обычная логика (семантически неизменная сторона уступит).
    const norm = (body: string) => body.replace(/\r\n?/g, "\n")
    if (
      norm(local.body) !== norm(base.body) &&
      norm(remote.body) !== norm(base.body) &&
      local.body.length <= MAX_BODY && remote.body.length <= MAX_BODY
    ) {
      const body = mergeText(base.body, local.body, remote.body)
      if (body !== null && body.length <= MAX_BODY) {
        return { merged: true, value: body as Note[K] }
      }
    }
  }
  if (base && same(local, base)) return { merged: true, value: remote[field] }
  if (base && same(remote, base)) return { merged: true, value: local[field] }

  if (!base) return { merged: false }
  switch (field) {
    case "body": {
      if (local.body.length > MAX_BODY || remote.body.length > MAX_BODY) {
        return { merged: false }
      }
      const body = mergeText(base.body, local.body, remote.body)
      if (body === null || body.length > MAX_BODY) return { merged: false }
      return { merged: true, value: body as Note[K] }
    }
    case "tags": {
      const tags = mergeTags(base.tags, local.tags, remote.tags)
      return tags
        ? { merged: true, value: tags as Note[K] }
        : { merged: false }
    }
    case "images": {
      const images = mergeAttachments(base.images, local.images, remote.images)
      return images
        ? { merged: true, value: images as Note[K] }
        : { merged: false }
    }
    case "files": {
      const files = mergeAttachments(
        base.files, local.files ?? [], remote.files ?? [])
      return files
        ? { merged: true, value: files as Note[K] }
        : { merged: false }
    }
    default:
      return { merged: false }
  }
}

// Слияние двух версий по полям относительно общего предка. Поле,
// изменённое одной стороной, берётся у неё; одинаково изменённое
// обеими — у более свежей; body/tags/images/files, изменённые
// обеими, сливаются поэлементно (combineField). null — поле
// изменено по-разному и не слилось, либо одна сторона удалила
// заметку, а другая правила содержимое.
export function mergeFields(
  base: Note | undefined, local: Note, remote: Note
): Note | null {
  const newer = local.updated >= remote.updated ? local : remote
  const older = newer === local ? remote : local
  const merged: Note = { ...newer }

  for (const field of FIELD_NAMES) {
    const combined = combineField(field, base, local, remote, newer)
    if (!combined.merged) return null
    Object.assign(merged, { [field]: combined.value })
  }

  if (base && !base.deleted && local.deleted !== remote.deleted) {
    const kept = local.deleted ? remote : local
    const edited = ([
      "title", "body", "images", "files", "folder", "tags", "pinned"
    ] as const)
      .some(field => !FIELDS[field](kept, base))
    if (edited) return null
  }

  merged.images = fillAttachments(
    fillAttachments(merged.images, newer.images), older.images)
  if (merged.files) {
    merged.files = fillAttachments(
      fillAttachments(merged.files, newer.files), older.files)
  }
  merged.created = Math.min(local.created, remote.created)
  return merged
}

export function mergeNotes(
  base: Record<string, { hash: string }>,
  local: Note[],
  localHashes: Record<string, string>,
  remote: Note[],
  remoteHashes: Record<string, string>,
  // Содержимое общего предка для заметок, изменённых с двух сторон.
  // Без него (объект вычищен) сливаются только совпавшие версии.
  baseNotes: ReadonlyMap<string, Note> = new Map(),
  // Заметки, которые на другой стороне есть, но не открылись:
  // их отсутствие в списке — не удаление.
  unreadable: ReadonlySet<string> = new Set()
): MergeResult {
  const left = new Map(local.map(note => [note.id, note]))
  const right = new Map(remote.map(note => [note.id, note]))
  const merged: Note[] = []
  const conflicts: NoteConflict[] = []
  const combined: string[] = []

  for (const id of new Set([...left.keys(), ...right.keys()])) {
    const localNote = left.get(id)
    const remoteNote = right.get(id)

    // Корзина — это deleted=true. Удаление навсегда убирает запись
    // совсем: заметка была в базе, на одной стороне её нет, а другая
    // её не меняла — значит, удалена. Новая (нет в базе) берётся, а
    // правка против удаления навсегда сохраняет заметку.
    if (!localNote || !remoteNote) {
      const hash = localNote ? localHashes[id] : remoteHashes[id]
      const before = base[id]?.hash
      if (before && hash === before && !unreadable.has(id)) continue
      merged.push((localNote ?? remoteNote)!)
      continue
    }

    const before = base[id]?.hash
    const localHash = localHashes[id]
    const remoteHash = remoteHashes[id]

    if (!localHash || !remoteHash) {
      throw new Error("Не хватает хэша заметки для слияния.")
    }

    if (localHash === remoteHash || remoteHash === before) {
      merged.push(localNote)
    } else if (localHash === before) {
      merged.push(remoteNote)
    } else {
      const fields = mergeFields(
        baseNotes.get(id), localNote, remoteNote)
      if (fields) {
        merged.push(fields)
        combined.push(id)
      } else {
        conflicts.push({
          noteId: id,
          local: localNote,
          remote: remoteNote,
          signature: id + ":" + localHash + ":" + remoteHash
        })
      }
    }
  }

  return { merged, conflicts, combined }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function resolveConflicts(
  result: MergeResult,
  choices: ConflictChoices,
  date: string,
  uuid: () => string = () => crypto.randomUUID()
): Note[] {
  const notes = result.merged.slice()

  for (const conflict of result.conflicts) {
    // По умолчанию обе версии: потеря данных — только явный выбор.
    const choice = choices[conflict.signature] ?? "both"

    if (choice !== "remote") {
      notes.push(conflict.local)
    }

    if (choice === "remote") {
      notes.push(conflict.remote)
    }

    if (choice === "both") {
      const suffix = " (конфликт, " + date + ")"
      let body = conflict.remote.body
      const images = conflict.remote.images.map(image => {
        const id = uuid()
        body = body.replace(
          new RegExp("muninn-img:" + escapeRegExp(image.id), "gi"),
          "muninn-img:" + id)
        return { ...image, id }
      })
      notes.push({
        ...conflict.remote,
        id: uuid(),
        title: (conflict.remote.title || "Без названия")
          .slice(0, 300 - suffix.length) + suffix,
        body,
        // Новые id картинок: ссылки objectId сохраняются, карты
        // вложений persistV2 пересоберёт по новым id.
        images
      })
    }
  }

  return notes
}

// 1.0.15: проигравшие версии конфликтов при данном выборе
// владельца — их вызывающий форсит в историю
// (history.withForcedHistory) перед публикацией решения, иначе
// версия младше settle пропадает без возможности отката.
// Выбор "both" (и умолчание) проигравшего не даёт: обе версии
// остаются заметками.
export function conflictLosers(
  result: MergeResult,
  choices: ConflictChoices
): { noteId: string; loser: "local" | "remote"; note: Note }[] {
  const out: { noteId: string; loser: "local" | "remote"; note: Note }[] = []
  for (const conflict of result.conflicts) {
    const choice = choices[conflict.signature] ?? "both"
    if (choice === "local") {
      out.push({ noteId: conflict.noteId, loser: "remote", note: conflict.remote })
    } else if (choice === "remote") {
      out.push({ noteId: conflict.noteId, loser: "local", note: conflict.local })
    }
  }
  return out
}
