import { describe, expect, it } from "vitest"

import type { V2State } from "./crypto"
import { mergeNotes } from "./merge"
import { newNote, type Note, type Vault } from "./models"
import {
  applyDelta,
  buildDelta,
  clearPending,
  loadPending,
  restorePending,
  restorePendingResult,
  savePending,
  savePendingDelta,
  sealPending,
  sealPendingDelta,
  type PendingSnapshot,
  type PendingStore
} from "./queue"
import { tasksFromNote } from "./tasks"
import { notePayloadHash } from "./vault-v2"

const VAULT_ID = "11111111-1111-4111-8111-111111111111"

const makeKey = () => crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])

function note(id: string, body: string): Note {
  return {
    ...newNote(body),
    id,
    title: "Заметка " + id,
    created: 1,
    updated: 1
  }
}

function vaultOf(notes: Note[], extra: Partial<Vault> = {}): Vault {
  return {
    schemaVersion: 1,
    id: VAULT_ID,
    folders: [],
    notes,
    ...extra
  }
}

async function baseOf(
  notes: Note[], manifestId = "m1", generation = 1
): Promise<V2State> {
  const noteObjects: V2State["noteObjects"] = {}
  for (const item of notes) {
    noteObjects[item.id] = {
      objectId: "obj-" + item.id,
      hash: await notePayloadHash(item),
      at: item.updated,
      refs: []
    }
  }
  return { manifestId, generation, noteObjects, attachments: {} }
}

function memoryStore() {
  const backing = new Map<string, Uint8Array>()
  const store: PendingStore = {
    async get(id) { return backing.get(id) },
    async put(id, bytes) { backing.set(id, bytes) },
    async delete(id) { backing.delete(id) },
    async keys() { return [...backing.keys()] }
  }
  return { backing, store }
}

async function hashesOf(notes: Note[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const item of notes) out[item.id] = await notePayloadHash(item)
  return out
}

describe("офлайн-очередь: дельта формата 2", () => {
  it("правка переживает перезагрузку, неизменённые — из свежего состояния", async () => {
    const key = await makeKey()
    const a = note("a", "первая")
    const b = note("b", "вторая")
    const c = note("c", "третья")
    const base = await baseOf([a, b, c])
    const editedB = { ...b, body: "вторая, правка офлайн", updated: 2 }
    const added = note("d", "новая офлайн")
    const local = vaultOf([added, a, editedB], {
      folders: [{ path: "Работа" }],
      searches: ["офлайн"]
    })

    const { backing, store } = memoryStore()
    const delta = await savePendingDelta(key, {
      vault: local, base, changed: 0, savedAt: 42
    }, store)

    // В хранилище только head и записи изменённых заметок,
    // ключи записей не содержат id заметок.
    expect(delta.changed.map(n => n.id).sort()).toEqual(["b", "d"])
    expect(delta.removed).toEqual(["c"])
    expect(delta.changedCount).toBe(3)
    expect(delta.order).toBeUndefined()
    expect(backing.size).toBe(3)
    for (const id of backing.keys()) {
      // Ключ записи — HMAC, plaintext id в нём появиться не может.
      // Проверяем по точному виду ключа, а не по вхождению буквы:
      // хэш может случайно начинаться с «b» или «d».
      if (id.startsWith(VAULT_ID + ":note:")) {
        expect(id).toMatch(new RegExp(
          "^" + VAULT_ID.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
          ":note:[0-9a-f]{32}$"))
      }
    }
    // Дельту без свежего состояния loadPending не разворачивает.
    expect(await loadPending(key, VAULT_ID, store)).toBeNull()

    // «Перезагрузка»: свежее состояние — та же база.
    const freshA = { ...a }
    const fresh = {
      vault: vaultOf([freshA, { ...b }, { ...c }]),
      v2: base
    }
    const restored = await restorePending(key, VAULT_ID, fresh, store)
    expect(restored?.format).toBe(2)
    expect(restored?.changed).toBe(3)
    expect(restored?.vault.notes.map(n => n.id)).toEqual(["d", "a", "b"])
    expect(restored?.vault.notes[2].body).toBe("вторая, правка офлайн")
    // Неизменённая заметка — объект свежего состояния, не копия.
    expect(restored?.vault.notes[1]).toBe(freshA)
    expect(restored?.vault.folders).toEqual([{ path: "Работа" }])
    expect(restored?.vault.searches).toEqual(["офлайн"])
    // Та же база: publish проходит поверх неё без 409.
    expect(restored?.base.manifestId).toBe("m1")
    expect(restored?.base.generation).toBe(1)
    expect(restored?.base.noteObjects.b.hash).toBe(base.noteObjects.b.hash)

    // clearPending удаляет head и все записи заметок.
    await clearPending(VAULT_ID, store)
    expect(backing.size).toBe(0)
    expect(await restorePending(key, VAULT_ID, fresh, store)).toBeNull()
  })

  it("legacy-снимок читается как раньше целиком", async () => {
    const key = await makeKey()
    const a = note("a", "секрет")
    const snapshot: PendingSnapshot = {
      vault: vaultOf([a]),
      base: await baseOf([a]),
      changed: 1,
      savedAt: 7
    }
    const { store } = memoryStore()
    await savePending(key, snapshot, store)

    expect(await loadPending(key, VAULT_ID, store)).toEqual(snapshot)
    // Свежее состояние новее, но legacy самодостаточен.
    const fresh = {
      vault: vaultOf([note("x", "чужая")]),
      v2: await baseOf([], "m9", 9)
    }
    const restored = await restorePending(key, VAULT_ID, fresh, store)
    expect(restored?.format).toBe(1)
    expect(restored?.vault).toEqual(snapshot.vault)
    expect(restored?.base).toEqual(snapshot.base)
    expect(restored?.changed).toBe(1)
  })

  it("свежее новее базы: перебазирование даёт 409 и трёхстороннее слияние", async () => {
    const key = await makeKey()
    const a = note("a", "общая")
    const b = note("b", "вторая")
    const base = await baseOf([a, b], "m1", 1)
    const localA = { ...a, body: "правка с телефона", updated: 2 }
    const { store } = memoryStore()
    await savePendingDelta(key, {
      vault: vaultOf([localA, b]), base, changed: 0, savedAt: 1
    }, store)

    // Другое устройство опубликовало правку B поверх той же базы.
    const remoteB = { ...b, body: "правка с ПК", updated: 3 }
    const freshNotes = [{ ...a }, remoteB]
    const fresh = {
      vault: vaultOf(freshNotes),
      v2: await baseOf(freshNotes, "m2", 2)
    }
    const restored = await restorePending(key, VAULT_ID, fresh, store)
    expect(restored?.vault.notes.map(n => n.body))
      .toEqual(["правка с телефона", "правка с ПК"])
    // Ожидаемый manifest — старый базовый, не текущий head:
    // publish даст 409, а не затёрт чужую правку B.
    expect(restored?.base.manifestId).toBe("m1")
    expect(restored?.base.manifestId).not.toBe(fresh.v2.manifestId)
    // Для изменённой A предок — base hash, для неизменённой B —
    // свежий: reconcile видит независимые правки.
    expect(restored?.base.noteObjects.a.hash).toBe(base.noteObjects.a.hash)
    expect(restored?.base.noteObjects.b.hash)
      .toBe(fresh.v2.noteObjects.b.hash)

    const result = mergeNotes(
      restored!.base.noteObjects,
      restored!.vault.notes,
      await hashesOf(restored!.vault.notes),
      freshNotes,
      await hashesOf(freshNotes)
    )
    expect(result.conflicts).toEqual([])
    expect(result.merged.map(n => n.body).sort())
      .toEqual(["правка с ПК", "правка с телефона"])
  })

  it("свежее старше базы: manifest подменяется, publish не пройдёт молча", async () => {
    const key = await makeKey()
    const a = note("a", "общая")
    const base = await baseOf([a], "m5", 5)
    const { store } = memoryStore()
    await savePendingDelta(key, {
      vault: vaultOf([{ ...a, body: "офлайн", updated: 2 }]),
      base, changed: 0, savedAt: 1
    }, store)

    // Initial snapshot из быстрого кэша отстал от базы дельты:
    // в облаке head, скорее всего, m5, и publish поверх него
    // затёр бы заметки, которых в отставшем снимке нет.
    const fresh = {
      vault: vaultOf([{ ...a }]),
      v2: await baseOf([a], "m3", 3)
    }
    const restored = await restorePending(key, VAULT_ID, fresh, store)
    expect(restored?.base.generation).toBe(5)
    expect(restored?.base.manifestId).not.toBe("m5")
    expect(restored?.base.manifestId).toContain("pending-stale:")
  })

  it("перестановка без правок содержимого хранит порядок", async () => {
    const a = note("a", "первая")
    const b = note("b", "вторая")
    const base = await baseOf([a, b])
    const delta = await buildDelta({
      vault: vaultOf([b, a]), base, changed: 0, savedAt: 1
    })
    expect(delta.changed).toEqual([])
    expect(delta.changedCount).toBe(0)
    expect(delta.order).toEqual(["b", "a"])
    expect(applyDelta(delta, vaultOf([{ ...a }, { ...b }]))
      .notes.map(n => n.id)).toEqual(["b", "a"])
  })

  it("чужой ключ: очередь в карантин, а не в мусор; новая пишется рядом", async () => {
    const oldKey = await makeKey()
    const newKey = await makeKey()
    const a = note("a", "общая")
    const base = await baseOf([a])
    const { backing, store } = memoryStore()
    await savePendingDelta(oldKey, {
      vault: vaultOf([{ ...a, body: "под старым ключом", updated: 2 }]),
      base, changed: 0, savedAt: 1
    }, store)
    const sizeBefore = backing.size

    const fresh = { vault: vaultOf([{ ...a }]), v2: base }
    const result = await restorePendingResult(newKey, VAULT_ID, fresh, store)
    expect(result.status).toBe("unreadable")
    // Байты не потеряны: head и запись заметки переехали в карантин.
    expect(backing.size).toBe(sizeBefore)
    expect([...backing.keys()].some(k => k.includes(":quarantine:")))
      .toBe(true)
    expect(backing.has(VAULT_ID)).toBe(false)

    // Новая правка под новым ключом пишется рядом, карантин цел.
    await savePendingDelta(newKey, {
      vault: vaultOf([{ ...a, body: "под новым ключом", updated: 3 }]),
      base, changed: 0, savedAt: 2
    }, store)
    expect([...backing.keys()].filter(k => k.includes(":quarantine:")))
      .toHaveLength(sizeBefore)
    const restored = await restorePending(newKey, VAULT_ID, fresh, store)
    expect(restored?.vault.notes[0].body).toBe("под новым ключом")
    await clearPending(VAULT_ID, store)
    expect([...backing.keys()].filter(k => k.includes(":quarantine:")))
      .toHaveLength(sizeBefore)
  })

  it("одна правка на синтетике: дельта в разы меньше полного снимка", async () => {
    const key = await makeKey()
    const notes = Array.from({ length: 2000 }, (_, i) =>
      note("n" + i, "текст заметки ".repeat(12) + i))
    const base = await baseOf(notes)
    const local = vaultOf(notes.map((item, i) =>
      i === 1000 ? { ...item, body: item.body + " правка", updated: 2 } : item))
    const snapshot: PendingSnapshot = {
      vault: local, base, changed: 1, savedAt: 1
    }

    const delta = await buildDelta(snapshot)
    expect(delta.changed).toHaveLength(1)
    expect(delta.order).toBeUndefined()

    const sealed = await sealPendingDelta(key, delta)
    const deltaBytes = sealed.head.length +
      Object.values(sealed.notes).reduce((sum, b) => sum + b.length, 0)
    const snapshotBytes = (await sealPending(key, VAULT_ID, snapshot)).length
    expect(deltaBytes).toBeLessThan(4096)
    expect(snapshotBytes).toBeGreaterThan(deltaBytes * 50)
  })
})

describe("tasksFromNote кэш", () => {
  it("тот же объект — тот же массив, мутация body пересчитывается", () => {
    const item = note("a", "- [ ] задача")
    const first = tasksFromNote(item)
    expect(tasksFromNote(item)).toBe(first)
    item.body = "- [x] задача\n- [ ] вторая"
    const next = tasksFromNote(item)
    expect(next).not.toBe(first)
    expect(next).toHaveLength(2)
    expect(next[0].done).toBe(true)
  })
})
