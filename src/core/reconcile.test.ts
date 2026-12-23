// Два устройства, настоящий клиент, воркер и SQLite.
// @ts-ignore
import { readdirSync, readFileSync } from "node:fs"
// @ts-ignore
import { createRequire } from "node:module"
// @ts-ignore
import { timingSafeEqual } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
// @ts-ignore
import worker from "../../worker/index.js"
import { connectCloud, publishHead } from "./cloud-client"
import type { Session } from "./crypto"
import { mergeFields } from "./merge"
import { newNote, type Note } from "./models"
import { rebaseDraft, reconcile } from "./reconcile"
import { createV2, loadRemoteState, persistV2 } from "./vault-v2"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")
const kv = new Map<string, Uint8Array>()

beforeEach(async () => {
  ;(crypto.subtle as any).timingSafeEqual ??= timingSafeEqual
  kv.clear()
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort())
    sql.exec(readFileSync("migrations/" + f, "utf8"))
  const DB = { prepare(q: string) {
    let args: unknown[] = []
    const s = {
      bind: (...a: unknown[]) => (args = a, s),
      first: async () => sql.prepare(q).get(...args) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({ meta: { changes: Number(sql.prepare(q).run(...args).changes) } })
    }
    return s
  } }
  const env = {
    DB, MUNINN_ACCESS_TOKEN: "t".repeat(48),
    VAULT: {
      put: async (k: string, v: Uint8Array) => void kv.set(k, new Uint8Array(v)),
      get: async (k: string) => kv.get(k)?.slice().buffer ?? null,
      delete: async (k: string) => void kv.delete(k)
    }
  }
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    worker.fetch(new Request("https://x" + path, init), env, {}))
  await connectCloud(env.MUNINN_ACCESS_TOKEN)
})

const image = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "чек.png", type: "image/png" as const, data: "AQID"
}
const ocr = (text: string) => (n: Note): Note =>
  ({ ...n, images: n.images.map(i => ({ ...i, ocr: text })) })
const edit = (value: Partial<Note>) => (n: Note): Note =>
  ({ ...n, ...value, updated: n.updated + 1000 })

// Устройства А и Б расходятся от одной версии, Б публикует первым.
async function diverge(
  a: (n: Note) => Note, b: (n: Note) => Note, dropBase = false
) {
  const created = (await createV2("пароль-для-теста")).session
  const start = await persistV2(created, {
    ...created.vault, notes: [{ ...newNote("текст"), images: [image] }]
  })
  const apply = (s: Session, f: (n: Note) => Note) =>
    ({ ...s.vault, notes: s.vault.notes.map(f) })
  await persistV2(start, apply(start, b))
  const local = apply(start, a)
  await expect(persistV2(start, local)).rejects.toMatchObject({ status: 409 })

  if (dropBase) start.v2!.noteObjects[local.notes[0].id].objectId =
    crypto.randomUUID()
  const remote = await loadRemoteState(start.key)
  const result = await reconcile(start.key, start.v2, local.notes, remote)
  if (!result.conflicts.length) {
    // Слитое действительно публикуется поверх чужой версии.
    await persistV2(
      { ...start, v2: remote.state }, { ...local, notes: result.merged })
    const saved = (await loadRemoteState(start.key)).vault.notes
    return { result, saved: saved[0] }
  }
  return { result, saved: undefined }
}

describe("слияние двух устройств", () => {
  it("OCR прочитан по-разному — не конфликт", async () => {
    const { result, saved } = await diverge(ocr("чек 500"), ocr("чек 5OO"))
    expect(result.conflicts).toEqual([])
    expect(saved!.images[0].ocr).toBeTruthy()
  })

  it("OCR здесь, правка текста там — не конфликт, целы оба", async () => {
    const { result, saved } =
      await diverge(ocr("чек 500"), edit({ body: "новый текст" }))
    expect(result.conflicts).toEqual([])
    expect(saved!.body).toBe("новый текст")
    expect(saved!.images[0].ocr).toBe("чек 500")
  })

  it("правка текста здесь, OCR там — не конфликт, целы оба", async () => {
    const { result, saved } =
      await diverge(edit({ body: "новый текст" }), ocr("чек 500"))
    expect(result.conflicts).toEqual([])
    expect(saved!.body).toBe("новый текст")
    expect(saved!.images[0].ocr).toBe("чек 500")
  })

  it("разные поля сливаются", async () => {
    const { result, saved } = await diverge(
      edit({ pinned: true, color: "blue" }), edit({ body: "новый", tags: ["т"] }))
    expect(result.conflicts).toEqual([])
    expect(saved).toMatchObject(
      { pinned: true, color: "blue", body: "новый", tags: ["т"] })
  })

  it("текст изменён с двух сторон — настоящий конфликт", async () => {
    const { result } = await diverge(edit({ body: "а" }), edit({ body: "б" }))
    expect(result.conflicts).toHaveLength(1)
  })

  it.each([
    [edit({ deleted: true }), edit({ body: "б" })],
    [edit({ body: "б" }), edit({ deleted: true })]
  ])("удаление против правки текста — конфликт", async (a, b) => {
    expect((await diverge(a, b)).result.conflicts).toHaveLength(1)
  })

  it("предок вычищен — решает владелец", async () => {
    const { result } = await diverge(
      edit({ pinned: true }), edit({ body: "б" }), true)
    expect(result.conflicts).toHaveLength(1)
  })

  it("ответ на публикацию потерян: в облаке свой же манифест", async () => {
    const { session } = await createV2("пароль-для-теста")
    let sent = ""
    await expect(persistV2(session, session.vault, "d", async (e, id, g) => {
      sent = id
      await publishHead(e, id, g)
      throw new Error("обрыв")
    })).rejects.toThrow("обрыв")
    expect((await loadRemoteState(session.key)).manifestId).toBe(sent)
  })
})

describe("сохранение открытого редактора", () => {
  const base = { ...newNote("текст"), updated: 1 }

  it("не затирает поля, пришедшие с другого устройства", () => {
    const current = { ...base, color: "blue" as const, updated: 5 }
    const { note, copy } = rebaseDraft(
      base, { ...base, body: "правка", updated: 3 }, current, "01.01")
    expect(note).toMatchObject({ body: "правка", color: "blue", updated: 3 })
    expect(copy).toBeUndefined()
  })

  it("чужой текст остаётся копией, повторно копия не создаётся", () => {
    const draft = { ...base, body: "моё" }
    const first = rebaseDraft(
      base, draft, { ...base, title: "я".repeat(300), body: "чужое" }, "01.01")
    expect(first.note.body).toBe("моё")
    expect(first.copy!.body).toBe("чужое")
    expect(first.copy!.title.length).toBeLessThanOrEqual(300)
    expect(rebaseDraft(
      draft, { ...draft, body: "моё 2" }, first.note, "01.01").copy)
      .toBeUndefined()
  })

  it("снятое поле остаётся снятым", () => {
    const old = { ...base, remindAt: 10 }
    expect(mergeFields(
      old, { ...old, remindAt: undefined }, { ...old, body: "б" })!.remindAt)
      .toBeUndefined()
  })
  it("регистр и слэши папки — не конфликт", () => {
    const old = { ...base, folder: "Импорт/Keep" }
    const merged = mergeFields(
      old,
      { ...old, folder: "импорт / keep/", updated: 5 },
      { ...old, folder: "ИМПОРТ//KEEP", updated: 6 })
    expect(merged).not.toBeNull()
  })

})
