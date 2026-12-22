import type { Note } from "./models"
import { stripTaskMarkers, tasksFromNote } from "./tasks"
import { noteTitle } from "./models"

export type SortField = "created" | "updated" | "title"
export type SortDir = "desc" | "asc"
export type ViewMode = "grid" | "list"

export interface SortOptions {
  field: SortField
  dir: SortDir
  pinnedFirst?: boolean
}

/**
 * Детерминированная сортировка заметок с запасными ключами (tie-breakers),
 * чтобы заметки с одинаковой датой (например, после импорта или массовых
 * действий) всегда шли в стабильном предсказуемом порядке.
 */
export function sortNotes(
  notes: readonly Note[],
  options: SortOptions
): Note[] {
  const { field, dir, pinnedFirst = true } = options
  const mult = dir === "asc" ? 1 : -1

  return [...notes].sort((a, b) => {
    if (pinnedFirst && a.pinned !== b.pinned) {
      return Number(b.pinned) - Number(a.pinned)
    }

    let primary = 0
    if (field === "created") {
      primary = (a.created - b.created) * mult
    } else if (field === "updated") {
      primary = (a.updated - b.updated) * mult
    } else {
      primary =
        noteTitle(a).localeCompare(noteTitle(b), "ru", {
          sensitivity: "base",
          numeric: true
        }) * mult
    }

    if (primary !== 0) return primary

    // Стабильные запасные ключи
    if (b.created !== a.created) return b.created - a.created
    if (b.updated !== a.updated) return b.updated - a.updated
    return a.id.localeCompare(b.id)
  })
}

/**
 * Форматирует дату и время заметки на русском языке.
 * Для текущего года год опускается в компактном режиме,
 * для прошлых лет — всегда показывается.
 */
export function formatNoteDateTime(
  timestamp: number,
  now: Date = new Date(),
  compact = true
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—"
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return "—"

  const sameYear = compact && d.getFullYear() === now.getFullYear()
  const datePart = d.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" })
  })
  const timePart = d.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit"
  })

  return `${datePart}, ${timePart}`
}

/**
 * Очищает Markdown-текст для аккуратного предпросмотра на карточке:
 * убирает технические маркеры задач, внутренние ссылки на картинки
 * muninn-img:, решётки заголовков и служебные символы разметки,
 * превращая чекбоксы в аккуратные ☐ / ☑.
 */
export function noteExcerpt(
  body: string,
  maxLength = 260,
  skipFirstLine = false
): string {
  if (!body) return ""

  const source = skipFirstLine
    ? body.split("\n").slice(1).join("\n")
    : body
  if (!source.trim()) return ""

  const cleaned = stripTaskMarkers(source)
    // Убрать встроенные изображения muninn-img (с ! и без)
    .replace(/!?\[[^\]]*\]\(muninn-img:[^)]+\)/gi, "")
    // Markdown-картинки: осмысленный alt оставить, служебный убрать
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_all, alt: string) =>
      /^(image|photo|picture|img|фото|картинка|изображение)$/i.test(alt.trim())
        ? ""
        : alt)
    // Wiki-ссылки [[Заголовок|Подпись]] -> Подпись, [[Заголовок]] -> Заголовок
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    // Markdown-ссылки [текст](url) -> текст
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/gi, "$1")
    // Код-блоки (убираем тройные бэктики)
    .replace(/^\s*```[^\n]*$/gm, "")
    // Заголовки
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    // Чекбоксы
    .replace(/^\s*[-*+]\s+\[ \]\s*/gm, "☐ ")
    .replace(/^\s*[-*+]\s+\[[xX]\]\s*/gm, "☑ ")
    // Маркированные списки
    .replace(/^\s*[-*+]\s+/gm, "• ")
    // Цитаты
    .replace(/^\s*>\s?/gm, "")
    // Инлайн-форматирование (**bold**, *italic*, ~~strike~~, ==mark==, `code`)
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    // Схлопнуть лишние пустые строки
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  if (cleaned.length <= maxLength) return cleaned
  return cleaned.slice(0, maxLength).trimEnd() + "…"
}

export function noteTaskProgress(note: Pick<Note, "id" | "body">): {
  done: number
  total: number
} {
  const list = tasksFromNote(note)
  if (!list.length) return { done: 0, total: 0 }
  let done = 0
  for (const t of list) {
    if (t.done) done++
  }
  return { done, total: list.length }
}
