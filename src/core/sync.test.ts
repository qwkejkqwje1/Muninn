import { describe, expect, it } from "vitest"

import { newNote, type Note } from "./models"
import {
  markTasks,
  stripTaskMarkers,
  tasksFromNote,
  toggleTask
} from "./tasks"
import { mergeNotes, resolveConflicts } from "./merge"
import {
  clearPending,
  loadPending,
  savePending,
  sealPending,
  unsealPending,
  type PendingSnapshot,
  type PendingStore
} from "./queue"

function note(body: string, id = "n"): Note {
  return {
    ...newNote(body),
    id,
    title: "Заметка",
    created: 1,
    updated: 1
  }
}

describe("стабильные ID задач", () => {
  it("временный ID, миграция маркера и перенос строк", () => {
    const before = note("Привет\r\n- [ ] Задача")
    expect(tasksFromNote(before)[0].id).toBe("n:1")

    const marked = note(markTasks(before.body))
    const [task] = tasksFromNote(marked)
    expect(task.id).toMatch(/^[a-f0-9-]{36}$/)
    expect(task.title).toBe("Задача")
    expect(markTasks(marked.body)).toBe(marked.body)
    expect(
      tasksFromNote(note("test\n" + marked.body))[0].id
    ).toBe(task.id)
    expect(stripTaskMarkers(marked.body)).toBe(before.body)
    expect(toggleTask(marked, task.id, "2026-12-28"))
      .toBe(marked.body.replace("[ ]", "[x]").replace("Задача", "Задача ✅ 2026-12-28"))
    expect(
      toggleTask(note(toggleTask(marked, task.id)), task.id)
    ).toBe(marked.body)
  })

  it("дубли маркеров лечатся перегенерацией второго", () => {
    const first = markTasks("- [X] one")
    const body = markTasks(first + "\n" + first)
    const [a, b] = tasksFromNote(note(body))

    expect(a.id).not.toBe(b.id)
    expect(body.split("\n")[0]).toBe(first)
    expect(b.done).toBe(true)
  })

  it("fenced-блоки и вложенные ограды игнорируются", () => {
    const block =
      "````ts\n- [x] x\n```\n- [ ] y\n````\n~~~\n- [ ] z\n~~~"
    expect(markTasks(block)).toBe(block)
    expect(tasksFromNote(note(block))).toHaveLength(0)
  })

  it("маркеры работают и для * / + списков", () => {
    const body = markTasks("* [ ] a\n+ [x] b")
    const tasks = tasksFromNote(note(body))
    expect(tasks.map(t => t.title)).toEqual(["a", "b"])
    expect(tasks.every(t => /^[a-f0-9-]{36}$/.test(t.id)))
      .toBe(true)
  })
})

describe("трёхстороннее слияние", () => {
  const base = { n: { hash: "0" } }

  for (const local of ["0", "a", "delete"]) {
    for (const remote of ["0", "a", "b", "delete"]) {
      it(`изменения ${local} / ${remote}`, () => {
        const make = (value: string) => ({
          ...note(value),
          deleted: value === "delete"
        })
        const result = mergeNotes(
          base,
          [make(local)],
          { n: local },
          [make(remote)],
          { n: remote }
        )

        if (local !== remote && local !== "0" && remote !== "0") {
          expect(result.conflicts).toHaveLength(1)
          const signature = result.conflicts[0].signature
          const both = resolveConflicts(result, {}, "01.01")
          expect(both).toHaveLength(2)
          expect(both[0].id).not.toBe(both[1].id)
          expect(both[1].title).toMatch(/конфликт/)
          expect(
            resolveConflicts(result, { [signature]: "remote" }, "")
          ).toEqual([make(remote)])
          expect(
            resolveConflicts(result, { [signature]: "local" }, "")
          ).toEqual([make(local)])
        } else {
          expect(result.conflicts).toHaveLength(0)
          expect(result.merged)
            .toEqual([make(local === "0" ? remote : local)])
        }
      })
    }
  }

  it("новые заметки с обеих сторон и коллизия ID", () => {
    const a = note("a")
    const b = note("b", "other")

    expect(
      mergeNotes({}, [a], { n: "a" }, [b], { other: "b" }).merged
    ).toEqual([a, b])
    expect(
      mergeNotes({}, [a], { n: "a" }, [note("b")], { n: "b" })
        .conflicts
    ).toHaveLength(1)
  })

  it("разные заметки в двух вкладках сливаются без диалога", () => {
    const local = [note("a1"), note("b", "b")]
    const remote = [note("a"), note("b1", "b")]
    const result = mergeNotes(
      { n: { hash: "a" }, b: { hash: "b" } },
      local,
      { n: "a1", b: "b" },
      remote,
      { n: "a", b: "b1" }
    )

    expect(result.conflicts).toEqual([])
    expect(result.merged).toEqual([local[0], remote[1]])
  })


  it("идентичное содержимое с разным updated — не конфликт", () => {
    const local = { ...note("текст"), updated: 1000, tags: ["б", "а"] }
    const remote = { ...note("текст"), updated: 2000, tags: ["а", "б"] }
    const result = mergeNotes(
      base, [local], { n: "left" }, [remote], { n: "right" })
    expect(result.conflicts).toEqual([])
    expect(result.merged).toEqual([remote])
  })

  it("разные маркеры задач при том же тексте — не конфликт", () => {
    const local = note(markTasks("- [ ] дело"))
    const remote = note(markTasks("- [ ] дело"))
    expect(local.body).not.toBe(remote.body)
    const result = mergeNotes(
      base, [local], { n: "left" }, [remote], { n: "right" })
    expect(result.conflicts).toEqual([])
  })

  it("невидимые различия — не конфликт (0.6.45)", () => {
    const local = {
      ...note("строка\r\n- [ ] дело  \r\n"),
      folder: "Входящие",
      tags: [" Кино ", "кино"],
      created: 100,
      updated: 1000
    }
    const remote = {
      ...note("строка\n- [ ] дело"),
      folder: "",
      tags: ["кино"],
      created: 200,
      updated: 2000
    }
    const result = mergeNotes(
      base, [local], { n: "left" }, [remote], { n: "right" })
    expect(result.conflicts).toEqual([])
    expect(result.merged[0].created).toBe(100)
  })

  it("OCR только на одной стороне — не конфликт и не теряется", () => {
    const image = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "a.png",
      type: "image/png" as const,
      objectId: "22222222-2222-4222-8222-222222222222"
    }
    const local = { ...note("текст"), images: [{ ...image, ocr: "чек" }], updated: 1000 }
    const remote = { ...note("текст"), images: [image], updated: 2000 }
    const result = mergeNotes(
      base, [local], { n: "left" }, [remote], { n: "right" })
    expect(result.conflicts).toEqual([])
    expect(result.merged[0].images[0].ocr).toBe("чек")
  })

  it("реальное различие тела при том же updated — конфликт", () => {
    const local = { ...note("моя версия"), updated: 1000 }
    const remote = { ...note("чужая версия"), updated: 1000 }
    const result = mergeNotes(
      base, [local], { n: "left" }, [remote], { n: "right" })
    expect(result.conflicts).toHaveLength(1)
  })

  it("подпись неизменённой пары сохраняет выбор при смене generation", () => {
    const local = note("local")
    const remote = note("remote")
    const versions = [2, 3].map(() =>
      mergeNotes(
        { n: { hash: "base" } },
        [local],
        { n: "left" },
        [remote],
        { n: "right" }
      )
    )
    const choices = {
      [versions[0].conflicts[0].signature]: "remote" as const
    }

    expect(resolveConflicts(versions[1], choices, ""))
      .toEqual([remote])
  })
})

describe("офлайн-очередь", () => {
  const key = () => crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  )

  function snapshot(): PendingSnapshot {
    return {
      vault: {
        schemaVersion: 1,
        id: "vault-1",
        folders: [],
        notes: [note("секрет")]
      },
      base: {
        manifestId: "m1",
        generation: 1,
        noteObjects: {},
        attachments: {}
      },
      changed: 1,
      savedAt: 42
    }
  }

  it("снимок зашифрован, AAD и ключ проверяются", async () => {
    const vaultKey = await key()
    const data = await sealPending(vaultKey, "vault-1", snapshot())

    expect(new TextDecoder().decode(data)).not.toContain("секрет")
    expect(await unsealPending(vaultKey, "vault-1", data))
      .toEqual(snapshot())
    expect(await sealPending(vaultKey, "vault-1", snapshot()))
      .not.toEqual(data)
    await expect(
      unsealPending(vaultKey, "vault-2", data)
    ).rejects.toThrow()
    await expect(
      unsealPending(await key(), "vault-1", data)
    ).rejects.toThrow()
  })

  it("снимок очереди не хранит миниатюры, оригинал и ссылки целы", async () => {
    const vaultKey = await key()
    const snap = snapshot()
    snap.vault.notes[0].images = [{
      id: "11111111-1111-4111-8111-111111111111",
      name: "a.webp", type: "image/webp",
      data: "AAAA", thumb: "BBBB",
      objectId: "22222222-2222-4222-8222-222222222222",
      thumbObjectId: "33333333-3333-4333-8333-333333333333"
    } as never]
    const restored = await unsealPending(
      vaultKey, "vault-1", await sealPending(vaultKey, "vault-1", snap))
    const image = restored.vault.notes[0].images[0]
    expect(image.thumb).toBeUndefined()
    expect(image.data).toBe("AAAA")
    expect(image.thumbObjectId)
      .toBe("33333333-3333-4333-8333-333333333333")
  })

  it("очередь переживает перезапуск и очищается после отправки", async () => {
    const vaultKey = await key()
    const backing = new Map<string, Uint8Array>()
    const store: PendingStore = {
      async get(id) { return backing.get(id) },
      async put(id, bytes) { backing.set(id, bytes) },
      async delete(id) { backing.delete(id) }
    }

    await savePending(vaultKey, snapshot(), store)
    expect(backing.size).toBe(1)

    // «Перезапуск»: новый доступ к тому же хранилищу.
    expect(await loadPending(vaultKey, "vault-1", store))
      .toEqual(snapshot())
    // Чужой ключ снимок не открывает и не роняет разблокировку.
    expect(await loadPending(await key(), "vault-1", store))
      .toBeNull()

    await clearPending("vault-1", store)
    expect(await loadPending(vaultKey, "vault-1", store))
      .toBeNull()
  })
})
