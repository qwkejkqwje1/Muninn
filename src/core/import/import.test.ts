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

import { fileAttachment } from "./types"
import { bytes64 } from "../crypto"

it("round-trip: все поля, картинка, файлы и напоминание", async () => {
  const imageId = "44444444-4444-4444-8444-444444444444"
  const pdfId = "55555555-5555-4555-8555-555555555555"
  const videoId = "66666666-6666-4666-8666-666666666666"
  const pdfBytes = strToU8("%PDF-fake-content")
  const videoBytes = strToU8("fake-mp4-bytes")
  const note: Note = {
    ...newNote("Тело с **разметкой**\n\n- [ ] задача\n\n[[Другая заметка]]"),
    id: "77777777-7777-4777-8777-777777777777",
    title: "Полная",
    folder: "Работа/Проекты",
    tags: ["дом", "важно"],
    color: "violet",
    pinned: true,
    archived: false,
    remindAt: 1704153600000,
    created: 1704067200000,
    updated: 1704067200100,
    images: [{
      id: imageId, name: "photo.png", type: "image/png",
      data: base64(photo)
    }],
    files: [
      { id: pdfId, name: "отчёт.pdf", type: "application/pdf",
        size: pdfBytes.length, data: base64(pdfBytes) },
      { id: videoId, name: "clip.mp4", type: "video/mp4",
        size: videoBytes.length, data: base64(videoBytes) }
    ]
  }
  const vault: Vault = {
    schemaVersion: 1,
    id: "33333333-3333-4333-8333-333333333333",
    folders: [],
    notes: [note]
  }
  const archive = new Map(
    Object.entries(unzipSync(buildObsidianZip(vault)))
  )
  // Экспорт пишет напоминание во frontmatter.
  const mdText = new TextDecoder().decode(
    [...archive.entries()].find(([name]) => name.endsWith(".md"))![1]
  )
  expect(mdText).toContain("muninn_remind_at: 2024-01-02T00:00:00.000Z")

  const r = markdown(archive)
  expect(r.candidates).toHaveLength(1)
  const c = r.candidates[0]
  expect(c.sourceId).toBe(note.id)
  expect(c.note).toMatchObject({
    title: "Полная",
    body: note.body,
    folder: "Работа/Проекты",
    tags: ["дом", "важно"],
    color: "violet",
    pinned: true,
    archived: false,
    remindAt: 1704153600000,
    created: 1704067200000,
    updated: 1704067200100
  })
  expect(c.paths).toEqual([`Attachments/${imageId}.png`])
  expect(c.filePaths).toEqual([
    `Attachments/${pdfId}-отчёт.pdf`,
    `Attachments/${videoId}-clip.mp4`
  ])
  // Вложения не попали в «пропущено».
  expect(r.skipped.join("\n")).not.toContain("Attachments/")
  // Материализация файлов как в ImportPanel: имя, тип, байты целы.
  const restored = c.filePaths.map(p => fileAttachment(p, archive.get(p)!))
  expect(restored.map(f => [f.name, f.type, f.size])).toEqual([
    ["отчёт.pdf", "application/pdf", pdfBytes.length],
    ["clip.mp4", "video/mp4", videoBytes.length]
  ])
  expect(bytes64(restored[0].data!)).toEqual(pdfBytes)
  expect(bytes64(restored[1].data!)).toEqual(videoBytes)
  // Повторный импорт собственного экспорта — дубликат.
  expect(await dedupe([note], r.candidates)).toHaveLength(0)
})

it("файловые ссылки Obsidian: вложения, чужие заметки, предупреждения", () => {
  const r = markdown(new Map<string, Uint8Array>([
    ["n.md", strToU8(
      "Текст [[Другая]] и [[Attachments/doc.pdf]]\n" +
      "![[Attachments/clip.mp4]]\n[[Attachments/gone.pdf]]"
    )],
    ["Attachments/doc.pdf", strToU8("pdf")],
    ["Attachments/clip.mp4", strToU8("mp4")],
    ["Attachments/orphan.bin", strToU8("bin")]
  ]))
  const c = r.candidates[0]
  expect(c.filePaths).toEqual([
    "Attachments/doc.pdf", "Attachments/clip.mp4"
  ])
  expect(c.note.body).toContain("[[Другая]]")
  expect(c.note.body).not.toContain("doc.pdf")
  expect(c.warnings.join("\n")).toContain("gone.pdf")
  // Несвязанное вложение не теряется молча.
  expect(r.skipped.join("\n")).toContain("orphan.bin")
})

it("remindAt из frontmatter, битая дата — предупреждение, не пропуск", () => {
  const ok = markdown(new Map([
    ["a.md", strToU8("---\nremindAt: 2024-01-02T00:00:00Z\n---\nТекст")]
  ])).candidates[0]
  expect(ok.note.remindAt).toBe(1704153600000)
  const bad = markdown(new Map([
    ["a.md", strToU8("---\nmuninn_remind_at: завтра\n---\nТекст")]
  ]))
  expect(bad.candidates).toHaveLength(1)
  expect(bad.candidates[0].note.remindAt).toBeUndefined()
  expect(bad.candidates[0].warnings.join("\n")).toContain("напоминания")
})

it("лимит импорта: вложения из Attachments и документы проходят", () => {
  expect(isImportable("Attachments/video.mp4", "Obsidian")).toBe(true)
  expect(isImportable("vault/doc.pdf", "Obsidian")).toBe(true)
  expect(isImportable("vault/video.mp4", "Obsidian")).toBe(false)
})
