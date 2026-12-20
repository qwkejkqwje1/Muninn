import { expect, it } from "vitest"
import { strToU8, unzipSync, zipSync } from "fflate"
import { keep } from "./keep"
import { tasks } from "./tasks"
import { telegram } from "./telegram"
import { markdown } from "./markdown"
import { dedupe } from "./dedupe"
import { newNote } from "../models"
const photo = strToU8("image"),
  bytes = (x: unknown) => strToU8(JSON.stringify(x))
const files = new Map([
  ["Takeout/Keep/photo.png", photo],
  [
    "Takeout/Keep/test.json",
    bytes({
      title: "Покупки",
      textContent: "Завтра",
      listContent: [
        { text: "Чай", isChecked: true },
        { text: "Хлеб", isChecked: false },
      ],
      labels: [{ name: "Дом" }],
      isTrashed: true,
      isPinned: true,
      isArchived: true,
      color: "RED",
      createdTimestampUsec: "1710000000000000",
      editedTimestampUsec: 1710000000011000,
      attachments: [{ filePath: "photo.png", mimetype: "image/png" }],
    }),
  ],
])
const tasksData = {
  items: [
    {
      title: "План",
      items: [
        {
          title: "Работа",
          notes: "Утром",
          due: "2024-01-02T00:00:00Z",
          status: "completed",
          completed: "2024-01-03T10:00:00Z",
        },
      ],
    },
  ],
}
const msg = {
  type: "message",
  id: 1,
  date: "2024-01-02T15:00:00",
  photo: "photo.png",
  text: [
    { type: "bold", text: "Б" },
    " ",
    { type: "italic", text: "К" },
    { type: "code", text: "1" },
    { type: "text_link", text: "сайт", href: "https://example.test" },
  ],
}
const chat = {
  messages: [
    msg,
    { ...msg, id: 2, date: "2024-01-02T15:10:00" },
    { ...msg, id: 3, date: "2024-01-02T15:21:00" },
    { ...msg, id: 4, date: "2024-01-03T09:00:00" },
    { id: 5, type: "service" },
  ],
}
const id = "e7292441-6263-4d92-9524-d9bafd35a886"
const md = `---
title: "Тест"
tags:
 - one
 - two
created: 2024-01-01T00:00:00Z
updated: 1704067200100
muninn_color: blue
muninn_folder: "Моя папка"
muninn_pinned: true
muninn_id: ${id}
---

Текст

![[Attachments/x.png]]`
const zip = zipSync({
  "Work/test.md": strToU8(md),
  "Attachments/x.png": photo,
  ".muninn/manifest.json": bytes({}),
  ".obsidian/config.json": bytes({}),
})
const obs = new Map(Object.entries(unzipSync(zip)))
it("читает Keep", () => {
  expect(keep(files).candidates[0]).toMatchObject({
    note: {
      title: "Покупки",
      body: "Завтра\n- [x] Чай\n- [ ] Хлеб",
      tags: ["Дом"],
      color: "rose",
      pinned: true,
      archived: true,
      deleted: true,
      created: 1710000000000,
      updated: 1710000000011,
    },
    paths: ["Takeout/Keep/photo.png"],
  })
})
it("переносит задачи Takeout и даты", () => {
  expect(tasks(tasksData).candidates[0].note).toMatchObject({
    title: "Задачи: План",
    body: "- [x] Работа (срок: 2024-01-02) (выполнено: 2024-01-03)\n  Утром",
  })
})
it.each([
  ["messages", 4],
  ["smart", 3],
  ["days", 2],
  ["feed", 1],
] as const)("группирует Telegram: %s", (mode, n) => {
  const r = telegram(chat, files, mode)
  expect(r.candidates).toHaveLength(n)
  expect(r.candidates[0].note.body).toContain("**Б** *К*`1`[сайт](https://example.test)")
  expect(r.skipped[0]).toContain("служебное")
  expect(r.candidates.flatMap((c) => c.paths)).toHaveLength(4)
})
it("разделяет ленту с 11 изображениями", () => {
  const r = telegram(
    { messages: Array.from({ length: 11 }, (_, i) => ({ ...msg, id: i })) },
    files,
    "feed",
  )
  expect(r.candidates.map((c) => c.paths.length)).toEqual([10, 1])
  expect(r.candidates[1].note.title).toContain("продолжение")
})
it("читает ZIP формата Muninn", () => {
  const r = markdown(obs)
  expect(r.skipped).toHaveLength(2)
  expect(r.candidates[0]).toMatchObject({
    sourceId: id,
    note: {
      title: "Тест",
      folder: "Моя папка",
      tags: ["one", "two"],
      body: "Текст",
      color: "blue",
      pinned: true,
      created: 1704067200000,
      updated: 1704067200100,
    },
    paths: ["Attachments/x.png"],
  })
})
it("показывает битые ссылки и ищет по имени", () => {
  const c = markdown(
    new Map([
      ["test/n.md", strToU8('---\ntags: ["one", "two"]\n---\n![](x.png) ![[bad.png]]')],
      ["y/x.png", photo],
    ]),
  ).candidates[0]
  expect(c.paths).toEqual(["y/x.png"])
  expect(c.warnings[0]).toContain("bad.png")
  expect(c.note.tags).toEqual(["one", "two"])
  expect(c.note.folder).toBe("test")
})
it("не обновляет заметку с совпавшим ID", async () => {
  const old = { ...newNote("Старое"), id }
  expect(await dedupe([old], markdown(obs).candidates)).toHaveLength(0)
  expect(old.body).toBe("Старое")
})
it("пропускает дубликаты внутри импорта", async () => {
  expect(await dedupe([], [...keep(files).candidates, ...keep(files).candidates])).toHaveLength(1)
})
it.each([() => keep(files), () => telegram(chat, files), () => tasks(tasksData), () => markdown(obs)])(
  "повтор не добавляет записей %#",
  async (parse) => {
    const old = parse().candidates.map((c) => ({
      ...newNote(),
      ...c.note,
      created: c.note.created ?? 0,
    }))
    expect(await dedupe(old, parse().candidates)).toHaveLength(0)
  },
)
it("изолирует ошибки записей", () => {
  for (const r of [
    keep(new Map([...files, ["bad.json", strToU8("{")]])),
    tasks({ items: [null, ...tasksData.items] }),
    telegram({ messages: [null, msg] }, files),
    markdown(
      new Map([
        ["bad.md", strToU8("---\nabc")],
        ["ok.md", strToU8("ok")],
      ]),
    ),
  ]) {
    expect(r.skipped[0]).toBeTruthy()
    expect(r.candidates).toHaveLength(1)
  }
  expect(tasks({ unknown: true }).skipped[0]).toContain("не распознан")
})
it("сохраняет отступы и пустой заголовок Muninn", () => {
  const r = markdown(new Map([["a.md", strToU8(`---\nmuninn_id: ${id}\ntitle: ""\n---\n\n    код  `)]]))
  expect(r.candidates[0].note).toMatchObject({ title: "", body: "    код  " })
})
it("не скачивает внешние изображения", () => {
  const r = markdown(
    new Map([
      ["a.md", strToU8("![](https://example.test/photo.png)")],
      ["photo.png", photo],
    ]),
  )
  expect(r.candidates[0].paths).toHaveLength(0)
  expect(r.candidates[0].warnings).toHaveLength(1)
})

import { buildObsidianZip } from "../portable"
import { base64 } from "../crypto"
import type { Note, Vault } from "../models"

it("round-trip: экспорт Muninn импортируется как дубликаты", async () => {
  const imageId = "11111111-1111-4111-8111-111111111111"
  const notes: Note[] = [
    {
      ...newNote("Текст с **разметкой**\n\n- [ ] задача"),
      id,
      title: "Первая",
      folder: "Работа/Проекты",
      tags: ["дом", "важно"],
      color: "blue",
      pinned: true,
      created: 1704067200000,
      updated: 1704067200100,
      images: [{
        id: imageId,
        name: "photo.png",
        type: "image/png",
        data: base64(photo)
      }]
    },
    {
      ...newNote("Архивная"),
      id: "22222222-2222-4222-8222-222222222222",
      title: "Вторая",
      folder: "Личное",
      archived: true,
      created: 1704067300000,
      updated: 1704067300000
    }
  ]
  const vault: Vault = {
    schemaVersion: 1,
    id: "33333333-3333-4333-8333-333333333333",
    folders: [],
    notes
  }
  const files = new Map(
    Object.entries(unzipSync(buildObsidianZip(vault)))
  )
  const r = markdown(files)

  expect(r.candidates).toHaveLength(2)
  const first = r.candidates.find(c => c.sourceId === id)!
  expect(first.note).toMatchObject({
    title: "Первая",
    folder: "Работа/Проекты",
    tags: ["дом", "важно"],
    color: "blue",
    pinned: true,
    archived: false,
    created: 1704067200000
  })
  expect(first.paths).toEqual([`Attachments/${imageId}.png`])
  const second = r.candidates.find(
    c => c.sourceId === notes[1].id
  )!
  expect(second.note.archived).toBe(true)
  expect(second.note.folder).toBe("Личное")

  // Повторный импорт собственного экспорта ничего не добавляет.
  expect(await dedupe(notes, r.candidates)).toHaveLength(0)
})

it("переполнение картинок уходит в продолжение", () => {
  const attachments = Array.from({ length: 12 }, (_, i) => ({
    filePath: `p${i}.png`,
    mimetype: "image/png"
  }))
  const many = new Map<string, Uint8Array>([
    ...attachments.map(
      (a): [string, Uint8Array] => [a.filePath, photo]
    ),
    ["n.json", bytes({ title: "Фото", attachments })]
  ])
  const r = keep(many)
  expect(r.candidates.map(c => c.paths.length)).toEqual([10, 2])
  expect(r.candidates[1].note.title).toContain("продолжение")
})

import { MAX_IMPORT_BYTES, formatSize, isImportable } from "./limits"
it("лимит импорта — 1 ГиБ, видео и служебное в него не входят", () => {
  expect(MAX_IMPORT_BYTES).toBe(1024 ** 3)
  expect(formatSize(300 * 1024 ** 2)).toBe("300 МиБ")
  expect(isImportable("vault/note.md", "Obsidian")).toBe(true)
  expect(isImportable("vault/photo.JPG", "Obsidian")).toBe(true)
  expect(isImportable("vault/video.mp4", "Obsidian")).toBe(false)
  expect(isImportable(".obsidian/workspace.json", "Obsidian")).toBe(false)
  expect(isImportable("Takeout/Keep/note.json", "Keep")).toBe(true)
  expect(isImportable("Takeout/Keep/clip.mov", "Keep")).toBe(false)
  expect(isImportable("result.json", "Telegram")).toBe(true)
  expect(isImportable("video_files/clip.mp4", "Telegram")).toBe(false)
  expect(isImportable("Tasks.json", "Tasks")).toBe(true)
  expect(isImportable("photo.png", "Tasks")).toBe(false)
})
