import { beforeEach, describe, expect, it, vi } from "vitest"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"

const cloud = {
  store: new Map<string, Uint8Array>(),
  head: null as string | null,
  generation: 0,
  writes: 0,
  failPublish: false
}
vi.mock("./cloud-client", async original => {
  const real = await original<typeof import("./cloud-client")>()
  const get = async (id: string) => {
    const b = cloud.store.get(id)
    if (b) return b
    throw new real.CloudError("нет", "NOT_FOUND", 404)
  }
  const put = async (id: string, _k: string, b: Uint8Array) => {
    cloud.writes++
    cloud.store.set(id, b)
  }
  const publish = async (_e: unknown, id: string, generation: number) => {
    if (cloud.failPublish) throw new Error("публикация упала")
    cloud.writes++
    cloud.head = id
    cloud.generation = generation
  }
  return {
    ...real,
    getHead2: async () => ({
      exists: !!cloud.head, manifestId: cloud.head,
      generation: cloud.generation, savedAt: 0
    }),
    getObject: get,
    putObject: put,
    checkObjectsExist: async (ids: string[]) =>
      new Set(ids.filter(id => cloud.store.has(id))),
    publishHead: publish,
    publishRekey: async (
      e: string, id: string, generation: number,
      header: unknown
    ) => {
      cloud.store.set("header",
        new TextEncoder().encode(JSON.stringify(header)))
      await publish(e, id, generation)
    }
  }
})

const { base64, createVault, rekeyEnvelope, unlockVault, encryptVault } =
  await import("./crypto")
const {
  createV2, persistV2, openV2, loadHeader, loadNoteVersion, replaceVault,
  updateHeaderV2, decryptObject, importV1ToV2
} = await import("./vault-v2")
const { buildChunkedZipBytes, restoreChunkedZip } = await import("./portable")
const { readBackup } = await import("./backup-read")
const { hydrateVault } = await import("./attachment-cache")
const { markCheckpoint } = await import("./history")
const { getLastSeenGeneration, recordGeneration } =
  await import("./rollback-guard")
const { newNote } = await import("./models")

const password = "длинный-тестовый-пароль"
const bytes = (seed: number) =>
  base64(new Uint8Array(64).map((_, i) => (i * 7 + seed) % 256))

function wipe() {
  cloud.store.clear()
  cloud.head = null
  cloud.generation = 0
  cloud.failPublish = false
}

// Живое хранилище: картинки, файл, история, корзина, папки, поиски.
async function source() {
  let { session, recovery } = await createV2(password)
  const note = newNote("первый текст")
  note.images = [{
    id: crypto.randomUUID(), name: "кот.png", type: "image/png",
    data: bytes(1), thumb: bytes(2), thumbType: "image/webp"
  }]
  note.files = [{
    id: crypto.randomUUID(), name: "акт.pdf", type: "application/pdf",
    size: 64, data: bytes(3)
  }]
  const trashed = { ...newNote("в корзине"), deleted: true }
  session = await persistV2(session, {
    ...session.vault, notes: [note, trashed],
    folders: [{ path: "Пустая", order: 0 }], searches: ["#кот"],
    sectionPrefs: { sort: "count", empty: ["Хобби"], parents: { "кино": "Пустая" }, colors: { "игры": "blue" } }
  })
  markCheckpoint(note.id)
  const first = session.vault.notes[0]
  // Вторая версия с другой картинкой: старая остаётся только в истории.
  session = await persistV2(session, {
    ...session.vault,
    notes: [{
      ...first, body: "второй текст", updated: Date.now() + 1,
      images: [{
        ...first.images[0], data: bytes(9), thumb: bytes(10),
        objectId: undefined, hash: undefined,
        thumbObjectId: undefined, thumbHash: undefined
      }]
    }, session.vault.notes[1]]
  })
  // Как после перезагрузки страницы: вложения только ссылками.
  session = await openV2((await loadHeader())!, password)
  expect(session.v2!.history![note.id]).toHaveLength(1)
  return { session, recovery, noteId: note.id }
}

async function makeZip() {
  const made = await source()
  const hydrated = await hydrateVault(made.session, made.session.vault,
    { includeDeleted: true })
  const zip = await buildChunkedZipBytes(made.session, hydrated)
  return { ...made, hydrated, zip }
}

const edit = (
  zip: Uint8Array, change: (entries: Record<string, Uint8Array>) => void
) => {
  const entries = unzipSync(zip)
  change(entries)
  return zipSync(entries, { level: 0 })
}

beforeEach(wipe)

describe("восстановление копии в пустое хранилище", () => {
  it("сверяет заметки, вложения и историю", async () => {
    const { session, noteId, zip, hydrated } = await makeZip()
    const history = session.v2!.history![noteId]
    wipe()
    await replaceVault(await restoreChunkedZip(zip, password))
    const opened = await openV2((await loadHeader())!, password)

    expect(opened.vault.notes).toHaveLength(2)
    for (const before of hydrated.notes) {
      const after = opened.vault.notes.find(n => n.id === before.id)!
      expect([after.title, after.body, after.deleted, after.updated])
        .toEqual([before.title, before.body, before.deleted, before.updated])
    }
    expect(opened.vault.folders).toEqual([{ path: "Пустая", order: 0 }])
    expect(opened.vault.searches).toEqual(["#кот"])
    expect(opened.vault.sectionPrefs).toEqual({
      sort: "count", empty: ["Хобби"],
      parents: { "кино": "Пустая" }, colors: { "игры": "blue" }
    })

    const full = await hydrateVault(opened, opened.vault,
      { includeDeleted: true })
    const note = full.notes.find(n => n.id === noteId)!
    expect(note.images[0].data).toBe(bytes(9))
    expect(note.files![0].data).toBe(bytes(3))

    expect(opened.v2!.history![noteId]).toEqual(history)
    const old = await loadNoteVersion(opened, history[0])
    expect(old.body).toBe("первый текст")
    const picture = await decryptObject(opened.key,
      old.images[0].objectId!, "attachment",
      cloud.store.get(old.images[0].objectId!)!)
    expect(base64(picture)).toBe(bytes(1))
    for (const ref of history[0].refs) {
      expect(cloud.store.has(ref)).toBe(true)
    }
  }, 60000)

  it("упавшая публикация не сбрасывает защиту от отката", async () => {
    const { session, zip } = await makeZip()
    recordGeneration(session.vault.id, 99)
    wipe()
    cloud.failPublish = true
    await expect(replaceVault(await restoreChunkedZip(zip, password)))
      .rejects.toThrow("публикация упала")
    expect(getLastSeenGeneration(session.vault.id)).toBe(99)
    cloud.failPublish = false
    await replaceVault(await restoreChunkedZip(zip, password))
    expect(getLastSeenGeneration(session.vault.id)).toBeLessThan(99)
  }, 60000)

  it("малая копия .muninn тоже загружает вложения", async () => {
    const { session } = await source()
    const hydrated = await hydrateVault(session, session.vault,
      { includeDeleted: true })
    const { envelope } = await encryptVault(session, hydrated)
    wipe()
    const restored = await importV1ToV2(envelope, password)
    const note = restored.vault.notes.find(n => !n.deleted)!
    expect(cloud.store.has(note.images[0].objectId!)).toBe(true)
    expect(cloud.store.has(note.files![0].objectId!)).toBe(true)
  }, 60000)
})

describe("проверить копию", () => {
  it("считает и ничего не пишет, в том числе по ключу восстановления", async () => {
    const { zip, recovery } = await makeZip()
    const writes = cloud.writes
    const stages: string[] = []
    const { report, data } = await readBackup(zip, password, {
      onProgress: (stage, done, total) => stages.push(`${stage} ${done}/${total}`)
    })
    expect(report).toMatchObject({
      notes: 2, trashed: 1, images: 1, files: 1, versions: 1,
      broken: [], warnings: []
    })
    expect(data).toBeUndefined()
    expect(stages).toContain("Проверка заметок 2/2")
    expect(stages).toContain("Проверка истории 1/1")
    const byKey = await readBackup(zip, recovery, { recoveryMode: true })
    expect(byKey.report.notes).toBe(2)
    expect(cloud.writes).toBe(writes)
  }, 60000)

  it("без keepData байты вложений не отдаются, с keepData — отдаются", async () => {
    const { zip, noteId } = await makeZip()
    const check = await readBackup(zip, password)
    expect(check.report).toMatchObject({ images: 1, files: 1, broken: [] })
    expect(check.data).toBeUndefined()
    const kept = await readBackup(zip, password, { keepData: true })
    const note = kept.data!.vault.notes.find(n => n.id === noteId)!
    expect(note.images[0].data).toBe(bytes(9))
    expect(note.files![0].data).toBe(bytes(3))
  }, 60000)

  it("обрезанный файл, битый манифест, неверный пароль", async () => {
    const { zip } = await makeZip()
    const cut = await readBackup(zip.slice(0, zip.length >> 1), password)
    expect(cut.report.fatal).toContain("обрезан")
    const manifest = await readBackup(edit(zip, e => {
      e["manifest.json"] = strToU8("{не json")
    }), password)
    expect(manifest.report.fatal).toContain("манифест")
    const wrong = await readBackup(zip, "совсем-не-тот-пароль")
    expect(wrong.report.fatal).toContain("Неверный пароль")
  }, 60000)

  it("называет отсутствующее вложение, битую заметку и версию", async () => {
    const { zip, noteId, session, hydrated } = await makeZip()
    const file = hydrated.notes.find(n => n.id === noteId)!.files![0]
    const trashed = session.vault.notes.find(n => n.deleted)!
    const broken = edit(zip, e => {
      delete e[`attachments/${file.id}.bin`]
      e[`notes/${trashed.id}.bin`][20] ^= 1
      delete e[`history/${session.v2!.history![noteId][0].objectId}.bin`]
    })
    const { report } = await readBackup(broken, password)
    expect(report.notes).toBe(1)
    expect(report.versions).toBe(0)
    expect(report.broken.map(b => [b.kind, b.id])).toEqual([
      ["вложение", file.id],
      ["заметка", trashed.id],
      ["версия", session.v2!.history![noteId][0].objectId]
    ])
    expect(report.broken[0].name).toContain("акт.pdf")
    expect(report.broken[0].reason).toContain("отсутствует")

    wipe()
    await expect(restoreChunkedZip(broken, password)).rejects.toThrow("битых объектов: 3")
    const partial = await restoreChunkedZip(broken, password, false, undefined,
      { acceptIncomplete: () => true })
    expect(partial.vault.notes).toHaveLength(1)
  }, 60000)

  it("замечает пропавшую заметку и пропавшую историю", async () => {
    const { zip, noteId } = await makeZip()
    const { report } = await readBackup(edit(zip, e => {
      delete e[`notes/${noteId}.bin`]
      delete e["history.bin"]
    }), password)
    expect(report.broken.map(b => b.id)).toContain(noteId)
    expect(report.broken.map(b => b.id)).toContain("history.bin")
  }, 60000)
})

// Найдено при разборе 0.6.62.
describe("заголовок после синхронизаций", () => {
  it("копия 0.6.62 с разошедшейся revision читается", async () => {
    const { zip } = await makeZip()
    const old = edit(zip, e => {
      const header = JSON.parse(strFromU8(e["header.json"]))
      header.revision += 5
      e["header.json"] = strToU8(JSON.stringify(header))
      const m = JSON.parse(strFromU8(e["manifest.json"]))
      delete m.noteIds
      delete m.historyVersions
      e["manifest.json"] = strToU8(JSON.stringify(m))
      delete e["meta.bin"]
      delete e["history.bin"]
    })
    const { report } = await readBackup(old, password)
    expect(report.fatal).toBeUndefined()
    expect(report.notes).toBe(2)
    expect(report.broken).toEqual([])
    expect(report.warnings[0]).toContain("История версий")
  }, 60000)

  it("заголовок новой копии открывают и прежние клиенты", async () => {
    const { zip } = await makeZip()
    const header = JSON.parse(strFromU8(unzipSync(zip)["header.json"]))
    await expect(unlockVault(header, password)).resolves.toBeTruthy()
  }, 60000)

  it("смена пароля не запирает хранилище", async () => {
    const { session } = await source()
    const next = password + "-новый"
    const { envelope } = await rekeyEnvelope(session.envelope, password, next)
    const { envelope: sealed } = await updateHeaderV2(session, envelope)
    await expect(unlockVault(sealed, next)).resolves.toBeTruthy()
    await expect(openV2((await loadHeader())!, next)).resolves.toBeTruthy()
  }, 60000)

  it("уже разошедшийся заголовок в облаке открывается", async () => {
    const { session } = await createVault(password)
    await persistV2(session, session.vault)
    const stale = { ...session.envelope, revision: 7 }
    await expect(openV2(stale, password)).resolves.toBeTruthy()
  }, 60000)
})
