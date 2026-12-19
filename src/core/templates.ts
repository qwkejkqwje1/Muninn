import type { Note } from "./models"
import { isLinkable } from "./links"

// Daily Notes и шаблоны: папки «Дневник» и «Шаблоны» — обычные
// папки заметок, никакой отдельной сущности в хранилище нет.

export const DAILY_FOLDER = "Дневник"
export const TEMPLATES_FOLDER = "Шаблоны"
export const DAILY_TEMPLATE_TITLE = "Дневник"

const pad = (n: number) => String(n).padStart(2, "0")

// Формат даты дневника из настроек: YYYY, MM, DD в любом порядке
// и с любыми разделителями, например DD.MM.YYYY.
export function dailyName(
  date: Date,
  format = "YYYY-MM-DD"
): string {
  return format
    .replaceAll("YYYY", String(date.getFullYear()))
    .replaceAll("MM", pad(date.getMonth() + 1))
    .replaceAll("DD", pad(date.getDate()))
}

export function fillTemplate(
  body: string,
  title: string,
  date = new Date(),
  format?: string
): string {
  const values: Record<string, string> = {
    title,
    date: dailyName(date, format),
    time: pad(date.getHours()) + ":" + pad(date.getMinutes())
  }
  return body.replace(
    /\{\{(title|date|time)\}\}/g,
    (_, key: string) => values[key] ?? ""
  )
}

export function isTemplate(note: Note): boolean {
  return note.folder.trim() === TEMPLATES_FOLDER
}

export function templateNotes(notes: Note[]): Note[] {
  return notes
    .filter(note => isLinkable(note) && isTemplate(note))
    .sort((a, b) =>
      a.title.localeCompare(b.title, "ru") || b.updated - a.updated
    )
}

// Шаблон дневника — заметка папки «Шаблоны» с заголовком «Дневник»,
// если владелец её завёл.
export function dailyTemplate(notes: Note[]): Note | undefined {
  return templateNotes(notes).find(
    note => note.title.trim().toLowerCase() ===
      DAILY_TEMPLATE_TITLE.toLowerCase()
  )
}

// Существующая заметка дня: папка «Дневник» и заголовок-дата.
export function findDaily(
  notes: Note[],
  date: Date,
  format?: string
): Note | undefined {
  const title = dailyName(date, format)
  return notes
    .filter(note =>
      isLinkable(note) &&
      note.folder.trim() === DAILY_FOLDER &&
      note.title.trim() === title
    )
    .sort((a, b) => b.updated - a.updated)[0]
}
