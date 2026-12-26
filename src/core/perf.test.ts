import { describe, it } from "vitest"
import type { Note } from "./models"
import { matchesSearch, parseSearch } from "./search"
import { buildLinkIndex } from "./links"
import { collectTagStatistics } from "./organization/tags"
import { buildSectionList, noteMatchesQuery, parseSearchQuery } from "./navigation"

// Замерный контур 0.7: синтетика масштаба хранилища Amy (~1800 заметок).
// Обычный прогон тестов его пропускает; замер:
//   PERF=1 npx vitest run src/core/perf.test.ts
const words = "заметка проект задача идея ссылка текст работа дом список план".split(" ")
function body(i: number): string {
  let out = ""
  for (let line = 0; line < 12; line++) {
    for (let w = 0; w < 8; w++) out += words[(i + line + w) % words.length] + " "
    out += "\n"
  }
  if (i % 10 === 0) out += "См. [[Заметка " + ((i + 10) % 1800) + "]] #важное\n"
  return out
}
const notes: Note[] = Array.from({ length: 1800 }, (_, i) => ({
  id: "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
  title: "Заметка " + i,
  body: body(i),
  folder: "Папка " + (i % 40),
  tags: i % 3 === 0 ? ["важное"] : [],
  images: [],
  color: "default",
  pinned: i % 50 === 0,
  archived: false,
  deleted: false,
  created: 1700000000000 + i,
  updated: 1700000000000 + i
}))

function medianMs(name: string, fn: () => void): number {
  fn() // прогрев
  const times: number[] = []
  for (let run = 0; run < 9; run++) {
    const start = performance.now()
    fn()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const median = times[4]
  console.log("PERF " + name + ": " + median.toFixed(2) + " ms")
  return median
}

describe.skipIf(!(globalThis as { process?: { env?: Record<string,string> } }).process?.env?.PERF)("perf 1800 notes", () => {
  it("замеры", () => {
    const query = parseSearch("проект #важное")
    const navQuery = parseSearchQuery("проект")
    medianMs("search matchesSearch", () => {
      for (const note of notes) matchesSearch(note, query)
    })
    medianMs("search noteMatchesQuery warm", () => {
      for (const note of notes) noteMatchesQuery(note, navQuery)
    })
    medianMs("collectTagStatistics", () => collectTagStatistics(notes))
    medianMs("buildLinkIndex", () => buildLinkIndex(notes))
    medianMs("buildSectionList", () => buildSectionList(notes, [], []))
  })
})
