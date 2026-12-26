import type { Note } from "./models"
import { stripTaskMarkers, tasksFromNote } from "./tasks"
import { noteTitle } from "./models"
import {
  linkHref,
  linkifyText,
  truncateSegments,
  type PreviewSegment
} from "./linkify"

export type { PreviewSegment }

export type SortField = "created" | "updated" | "title"
export type SortDir = "desc" | "asc"
export type ViewMode = "grid" | "list" | "table"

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

// Дата на карточке: свежие — словами, остальные без времени.
// Полная дата остаётся в подсказке.
export function formatRelativeDate(
  timestamp: number,
  now: Date = new Date()
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—"
  const d = new Date(timestamp)
  const day = (x: Date) =>
    Date.UTC(x.getFullYear(), x.getMonth(), x.getDate())
  const ago = Math.round((day(now) - day(d)) / 86_400_000)
  if (ago === 0) {
    return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
  }
  if (ago === 1) return "вчера"
  return d.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" })
  })
}

/**
 * Очищает Markdown-текст для аккуратного предпросмотра на карточке:
 * убирает технические маркеры задач, внутренние ссылки на картинки
 * muninn-img:, решётки заголовков и служебные символы разметки,
 * превращая чекбоксы в аккуратные ☐ / ☑.
 */
function cleanPreviewText(source: string, keepLinks: boolean): string {
  return stripTaskMarkers(source)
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
    // Автолинк <https://…> -> голый URL, его подхватит линкификация
    .replace(/<(https?:\/\/[^>\s]+)>/gi, "$1")
    // Markdown-ссылки: в сегментном превью сохраняем [текст](url),
    // чтобы подпись осталась кликабельной; в обычном тексте — только текст.
    // Относительные адреса ссылкой не делаем, показываем подпись.
    .replace(
      /\[([^\]]+)\]\(\s*([^\s)]+)(?:\s+"[^"]*")?\s*\)/g,
      (_all, label: string, href: string) =>
        keepLinks && linkHref(href) ? `[${label}](${href})` : label
    )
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
}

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
  const cleaned = cleanPreviewText(source, false)
  if (cleaned.length <= maxLength) return cleaned
  return cleaned.slice(0, maxLength).trimEnd() + "…"
}

/**
 * То же превью, но сегментами текст/ссылка: все URL кликабельны,
 * markdown-подпись ведёт на свой адрес, href не теряется при обрезке.
 */
export function noteExcerptSegments(
  body: string,
  maxLength = 260,
  skipFirstLine = false
): PreviewSegment[] {
  if (!body) return []
  const source = skipFirstLine
    ? body.split("\n").slice(1).join("\n")
    : body
  if (!source.trim()) return []
  const cleaned = cleanPreviewText(source, true)
  if (!cleaned) return []
  return truncateSegments(linkifyText(cleaned), maxLength)
}

/**
 * Заголовок карточки сегментами: ссылка в заголовке (в том числе
 * заголовок-URL из первой строки тела) кликабельна целиком, даже
 * если видимая подпись обрезана до 70 символов.
 */
export function noteTitleSegments(note: Note): PreviewSegment[] {
  if (note.title.trim()) {
    return truncateSegments(linkifyText(note.title.trim()), 70)
  }
  for (const line of note.body.split("\n")) {
    const cleaned = line
      .replace(/!?\[[^\]]*\]\(muninn-img:[^)]+\)/gi, "")
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_all, alt: string) =>
        /^(image|photo|picture|img|фото|картинка|изображение)$/i.test(alt.trim())
          ? ""
          : alt)
      .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, "$2")
      .replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/<(https?:\/\/[^>\s]+)>/gi, "$1")
      .replace(
        /\[([^\]]+)\]\(\s*([^\s)]+)(?:\s+"[^"]*")?\s*\)/g,
        (_all, label: string, href: string) =>
          linkHref(href) ? `[${label}](${href})` : label
      )
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .trim()
    if (!cleaned) continue
    const segments = linkifyText(cleaned)
    if (segments.some(s => s.text.trim())) {
      return truncateSegments(segments, 70)
    }
  }
  return [{ type: "text", text: "Без названия" }]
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
