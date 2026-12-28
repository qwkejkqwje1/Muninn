import { beforeEach, describe, expect, it, vi } from "vitest"

const cloud = new Map<string, Uint8Array>()
let head: { manifestId: string; generation: number } | null = null

vi.mock("./cloud-client", () => ({
  getHead2: async () => head
    ? { exists: true, ...head, savedAt: 1 }
    : { exists: false, manifestId: null, generation: null, savedAt: null },
  getObject: async (id: string) => {
    const v = cloud.get(id)
    if (!v) throw new Error("нет объекта " + id)
    return v
  },
  putObject: async (id: string, _k: string, bytes: Uint8Array) => {
    cloud.set(id, bytes)
  },
  publishHead: async (_e: string | null, id: string, generation: number) => {
    head = { manifestId: id, generation }
  }
}))

import { createVault, type Session } from "./crypto"
import {
  loadNoteVersion, loadRemoteState, persistV2
} from "./vault-v2"
import { newNote } from "./models"
import { findOrphans } from "./orphans"
import { markCheckpoint, SETTLE_MS } from "./history"

beforeEach(() => {
  cloud.clear()
  head = null
  vi.useRealTimers()
})

async function setup() {
  const created = await createVault("правильный длинный пароль 123")
  let session: Session = created.session
  const note = newNote("первая версия")
  note.updated = Date.now() - 3 * SETTLE_MS
  session = await persistV2(
    session, { ...session.vault, notes: [note] })
  // Версия опубликована давно: settle считается от persistedAt.
  session.v2!.noteObjects[note.id].persistedAt = note.updated
  return { session, noteId: note.id }
}

async function edit(
  session: Awaited<ReturnType<typeof persistV2>>,
  noteId: string, body: string, updated: number
) {
  const note = session.vault.notes.find(n => n.id === noteId)!
  return persistV2(session, {
    ...session.vault,
    notes: [{ ...note, body, updated }]
  })
}

describe("история версий в хранилище", () => {
  it("устоявшаяся версия попадает в зашифрованный манифест и читается", async () => {
    const { session, noteId } = await setup()
    const next = await edit(session, noteId, "вторая версия", Date.now())

    const list = next.v2!.history![noteId]
    expect(list).toHaveLength(1)

    const old = await loadNoteVersion(next, list[0])
    expect(old.body).toBe("первая версия")

    // манифест на «сервере» содержит историю и после перезагрузки
    const remote = await loadRemoteState(next.key)
    expect(remote.state.history![noteId]).toHaveLength(1)
  })

  it("быстрые автосохранения не засоряют историю", async () => {
    const { session, noteId } = await setup()
    let s = await edit(session, noteId, "a", Date.now())
    const before = s.v2!.history![noteId].length
    s = await edit(s, noteId, "ab", Date.now())
    s = await edit(s, noteId, "abc", Date.now())
    expect(s.v2!.history![noteId].length).toBe(before)
  })

  it("перед восстановлением текущее состояние сохраняется принудительно", async () => {
    const { session, noteId } = await setup()
    let s = await edit(session, noteId, "рабочий текст", Date.now())
    const before = s.v2!.history![noteId].length
    markCheckpoint(noteId)
    s = await edit(s, noteId, "восстановленный", Date.now())
    const list = s.v2!.history![noteId]
    expect(list.length).toBe(before + 1)
    const saved = await loadNoteVersion(s, list[list.length - 1])
    expect(saved.body).toBe("рабочий текст")
  })

  it("сборка мусора не трогает версии истории", async () => {
    const { session, noteId } = await setup()
    const next = await edit(session, noteId, "вторая", Date.now())
    const versionId = next.v2!.history![noteId][0].objectId
    const objects = [...cloud.keys()].map(id => ({
      id, kind: "note", size: 1, created: 0
    }))
    const plan = findOrphans(next.v2!, next.vault, objects)
    expect(plan.deleteIds).not.toContain(versionId)
  })

  it("удалённая из хранилища заметка уносит историю с собой", async () => {
    const { session, noteId } = await setup()
    let s = await edit(session, noteId, "вторая", Date.now())
    s = await persistV2(s, { ...s.vault, notes: [] })
    expect(s.v2!.history![noteId]).toBeUndefined()
  })

  it("реестр папок (пустые папки, цвет) переживает сохранение", async () => {
    const { session } = await setup()
    const next = await persistV2(session, {
      ...session.vault,
      folders: [{ path: "Идеи/Черновики", color: "green" }, { path: "Пусто" }]
    })
    const remote = await loadRemoteState(next.key)
    expect(remote.vault.folders).toEqual([
      { path: "Идеи/Черновики", color: "green" }, { path: "Пусто" }
    ])
  })
})
