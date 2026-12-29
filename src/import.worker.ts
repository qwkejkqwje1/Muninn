import { unzip } from "fflate"
import { keep } from "./core/import/keep"
import { tasks } from "./core/import/tasks"
import { telegram } from "./core/import/telegram"
import { markdown } from "./core/import/markdown"
import { dedupe } from "./core/import/dedupe"
import { attempt, read, report, type Source, type Mode, type Files } from "./core/import/types"
import { MAX_IMPORT_BYTES, MAX_IMPORT_FILES, formatSize, isImportable } from "./core/import/limits"
import type { Note } from "./core/models"
self.onmessage = async ({
  data,
}: {
  data: { source: Source; mode: Mode; input: File[]; notes: Note[] }
}) => {
  try {
    const { input, mode, source, notes } = data,
      files: Files = new Map(),
      seen = new Set<string>()
    let size = 0
    let skippedFiles = 0
    const total = input.reduce((a, f) => a + f.size, 0)
    if (total > MAX_IMPORT_BYTES)
      throw Error(
        `Размер выбранных файлов — ${formatSize(total)}, лимит импорта — ${formatSize(MAX_IMPORT_BYTES)}. ` +
          "Разбей архив на части меньше 1 ГиБ и импортируй по очереди: уже импортированные заметки Muninn пропустит как дубликаты.",
      )
    function accept(name: string, length: number) {
      if (name.endsWith("/")) return false
      // Видео, аудио и служебные файлы внутри ZIP не импортируются:
      // не распаковываем их и не считаем в лимит.
      if (!isImportable(name, source)) {
        skippedFiles++
        return false
      }
      if (seen.has(name) || ["__proto__", "constructor", "prototype"].includes(name))
        throw Error(`Повторяющийся или недопустимый путь: ${name}`)
      seen.add(name)
      size += length
      if (size > MAX_IMPORT_BYTES || seen.size > MAX_IMPORT_FILES)
        throw Error(
          `После распаковки заметки и картинки занимают ${formatSize(size)} — больше лимита ${formatSize(MAX_IMPORT_BYTES)} ` +
            `или ${MAX_IMPORT_FILES} файлов. Разбей архив на части и импортируй по очереди, дубликаты пропустятся.`,
        )
      return true
    }
    for (const file of input) {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (/\.zip$/i.test(file.name))
        await new Promise<void>((ok, fail) =>
          unzip(bytes, { filter: (f) => accept(f.name, f.originalSize) }, (err, result) => {
            if (err) return fail(Error("Не удалось распаковать ZIP"))
            for (const [name, b] of Object.entries(result)) files.set(name, b)
            ok()
          }),
        )
      else if (accept(file.name, file.size)) files.set(file.name, bytes)
    }
    self.postMessage({ progress: `Разбор файлов: ${files.size}` })
    const r = source === "Keep" ? keep(files) : source === "Obsidian" ? markdown(files) : report()
    if (source === "Tasks" || source === "Telegram")
      for (const [name, bytes] of files) {
        if (!/\.json$/i.test(name)) {
          if (source === "Tasks") r.skipped.push(`${name}: не JSON`)
          continue
        }
        attempt(r, name, () => {
          const json: unknown = JSON.parse(read(bytes)),
            part = source === "Tasks" ? tasks(json) : telegram(json, files, mode, name)
          for (const c of part.candidates) r.candidates.push(c)
          for (const msg of part.skipped) r.skipped.push(`${name}: ${msg}`)
        })
      }
    if (skippedFiles)
      r.skipped.push(
        `Пропущено неподдерживаемых файлов: ${skippedFiles} (видео и аудио вне папки Attachments, а также служебные файлы не импортируются)`,
      )
    if (!r.candidates.length && !r.skipped.length) r.skipped.push("Не найдены файлы выбранного формата")
    self.postMessage({ progress: `Проверка дубликатов: ${r.candidates.length}` })
    await dedupe(notes, r.candidates)
    // Байты всех вложений кандидатов: картинок и файлов.
    const images: Files = new Map()
    for (const c of r.candidates)
      for (const path of [...c.paths, ...c.filePaths])
        images.set(path, files.get(path)!)
    self.postMessage({ result: r, images })
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : "Ошибка чтения архива" })
  }
}
