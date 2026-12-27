// 1.0.6: проверка набора миграций D1 перед деплоем.
// Миграции применяются вручную ДО выкладки воркера:
//   npx wrangler d1 migrations apply <база> --remote
// Этот скрипт не ходит в Cloudflare: он следит, чтобы файлы в
// migrations/ шли подряд без пропусков и дублей номеров, и печатает
// последнюю миграцию — её номер сверяют с применённой на живой D1.
import { readdirSync } from "node:fs"

const dir = new URL("../migrations/", import.meta.url)
const files = readdirSync(dir)
  .filter(f => f.endsWith(".sql"))
  .sort()

const seen = new Set()
let expected = 1
for (const file of files) {
  const match = /^(\d{4})_[a-z0-9_]+\.sql$/.exec(file)
  if (!match) {
    console.error("Миграция с некорректным именем: " + file)
    process.exit(1)
  }
  const number = Number(match[1])
  if (seen.has(number)) {
    console.error("Дублирующийся номер миграции: " + file)
    process.exit(1)
  }
  seen.add(number)
  if (number !== expected) {
    console.error(
      "Пропуск в миграциях: ожидалась " +
      String(expected).padStart(4, "0") + ", найдена " + file)
    process.exit(1)
  }
  expected++
}

console.log(
  "Миграций: " + files.length +
  ", последняя: " + (files[files.length - 1] ?? "нет") +
  ". Перед деплоем воркера примените их к живой D1 вручную.")
