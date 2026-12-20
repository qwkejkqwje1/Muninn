import type { Source } from "./types"

// Импорт целиком держится в памяти вкладки до подтверждения,
// поэтому лимит есть, но 256 МиБ на живом архиве Amy оказалось мало.
export const MAX_IMPORT_BYTES = 1024 ** 3 // 1 ГиБ
export const MAX_IMPORT_FILES = 50000

const image = /\.(png|jpe?g|webp|gif)$/i

// Внутри ZIP часто лежат видео, аудио и служебные папки, которые
// Muninn всё равно не импортирует. Они не должны ни распаковываться,
// ни съедать лимит: считаем только то, что реально попадёт в заметки.
export function isImportable(name: string, source: Source): boolean {
  if (name.endsWith("/")) return false
  if (/(^|\/)\.(obsidian|muninn)\//i.test(name)) return false
  switch (source) {
    case "Obsidian":
      return /\.md$/i.test(name) || image.test(name)
    case "Tasks":
      return /\.json$/i.test(name)
    case "Keep":
    case "Telegram":
      return /\.json$/i.test(name) || image.test(name)
  }
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} ГиБ`
  return `${Math.round(bytes / 1024 ** 2)} МиБ`
}
