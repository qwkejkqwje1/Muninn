import { describe, expect, it } from "vitest"
import {
  aiNoteBody, base64Url, bytesFromBase64Url, clipperBookmarklet,
  decryptAiPackage, decryptJson, encryptJson, parseClipHash,
  selectAiNotes
} from "./external"
import { newNote, type Note } from "./models"
// @ts-expect-error скрипт без типов, как seal-inbox.mjs
import { decryptAiPackage as cliDecrypt, renderPackage } from "../../scripts/ai-package.mjs"

function note(partial: Partial<Note>): Note {
  return { ...newNote(partial.body ?? ""), ...partial }
}

describe("1.0 внешний контур: шифрование", () => {
  it("снимок открывается только своим ключом и своим AAD", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32))
    const payload = await encryptJson(
      { v: 1, title: "Секрет", body: "текст заметки" },
      key, "muninn-public-v1:abc")
    // Сервер видит только base64url-шифротекст.
    expect(payload).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(payload).not.toContain("Секрет")
    const opened = await decryptJson<{ title: string }>(
      payload, key, "muninn-public-v1:abc")
    expect(opened.title).toBe("Секрет")
    const wrongKey = crypto.getRandomValues(new Uint8Array(32))
    await expect(decryptJson(payload, wrongKey, "muninn-public-v1:abc"))
      .rejects.toThrow()
    await expect(decryptJson(payload, key, "muninn-public-v1:other"))
      .rejects.toThrow()
  })

  it("AI-пакет: чужой ключ не открывает", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32))
    const grantId = "33333333-3333-4333-8333-333333333333"
    const payload = await encryptJson({
      v: 1,
      scope: { kind: "folder", value: "Дом" },
      createdAt: 1,
      notes: [{
        title: "Кот", body: "мяу", folder: "Дом", tags: [],
        created: 1, updated: 1
      }]
    }, key, "muninn-ai-v1:" + grantId)
    const opened = await decryptAiPackage(
      payload, base64Url(key), grantId)
    expect(opened.notes[0].body).toBe("мяу")
    const wrong = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    await expect(decryptAiPackage(payload, wrong, grantId))
      .rejects.toThrow()
  })

  it("CLI получателя открывает пакет клиентского шифрования", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32))
    const grantId = "44444444-4444-4444-8444-444444444444"
    const payload = await encryptJson({
      v: 1,
      scope: { kind: "tasks", value: "" },
      createdAt: 1,
      notes: [{
        title: "Дом", body: "- [ ] купить молоко", folder: "Дом",
        tags: [], created: 1, updated: 1
      }]
    }, key, "muninn-ai-v1:" + grantId)
    const opened = await cliDecrypt(payload, base64Url(key), grantId)
    expect(opened.notes[0].body).toContain("купить молоко")
    expect(renderPackage(opened)).toContain("## Дом")
    const wrong = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    await expect(cliDecrypt(payload, wrong, grantId)).rejects.toThrow()
  })

  it("base64url round-trip", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(64))
    expect(bytesFromBase64Url(base64Url(bytes))).toEqual(bytes)
  })
})

describe("1.0 AI-объём", () => {
  const notes = [
    note({ title: "А", folder: "Дом", body: "текст #кот" }),
    note({ title: "Б", folder: "Дом/Кухня", body: "- [ ] купить молоко" }),
    note({ title: "В", folder: "Работа", tags: ["кот"], body: "отчёт" }),
    note({ title: "Г", folder: "Дом", deleted: true, body: "мусор" }),
    note({ title: "Д", folder: "Работа", body: "- [x] готово" })
  ]

  it("папка включает вложенные, удалённые не попадают", () => {
    expect(selectAiNotes(notes, { kind: "folder", value: "Дом" })
      .map(n => n.title)).toEqual(["А", "Б"])
  })

  it("тег ищется и в поле, и в тексте", () => {
    expect(selectAiNotes(notes, { kind: "tag", value: "#Кот" })
      .map(n => n.title)).toEqual(["А", "В"])
  })

  it("задачи — только открытые", () => {
    expect(selectAiNotes(notes, { kind: "tasks", value: "" })
      .map(n => n.title)).toEqual(["Б"])
  })

  it("выдача «задачи» отдаёт только строки открытых задач", () => {
    const body = [
      "личный текст, не для выдачи",
      "- [ ] купить молоко 📅 2026-12-28",
      "- [x] уже сделано",
      "  - [ ] вложенная открытая",
      "ещё личный абзац"
    ].join("\n")
    const extracted = aiNoteBody(note({ body }), { kind: "tasks", value: "" })
    expect(extracted).toBe(
      "- [ ] купить молоко 📅 2026-12-28\n  - [ ] вложенная открытая")
    expect(extracted).not.toContain("личный")
    // Остальные объёмы отдают заметку целиком, как раньше.
    expect(aiNoteBody(note({ body }), { kind: "tag", value: "кот" }))
      .toBe(body)
  })
})

describe("1.0 клиппер", () => {
  it("букмарклет без токенов, вырезка во фрагменте, не в query", () => {
    const code = decodeURIComponent(
      clipperBookmarklet("https://muninn.example")
        .replace(/^javascript:/, ""))
    expect(code).toContain("https://muninn.example/")
    expect(code).toContain("clip:'1'")
    expect(code).toContain("'#'+p.toString()")
    expect(code).not.toContain("searchParams.set")
    expect(code).not.toMatch(/mdt_|mwt_|mai_|Authorization/)
  })

  it("фрагмент клиппера разбирается, чужой фрагмент — нет", () => {
    const hash = "#clip=1&title=" + encodeURIComponent("Заголовок") +
      "&text=" + encodeURIComponent("выделение & текст") +
      "&url=" + encodeURIComponent("https://example.com/a?b=1")
    expect(parseClipHash(hash)).toEqual({
      title: "Заголовок",
      text: "выделение & текст",
      url: "https://example.com/a?b=1"
    })
    expect(parseClipHash("#ключ-снимка")).toBeNull()
    expect(parseClipHash("")).toBeNull()
  })
})
