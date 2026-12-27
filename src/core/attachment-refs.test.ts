import { expect, it, vi } from "vitest"
import { createVault, base64 } from "./crypto"
import { newNote } from "./models"
import { persistV2 } from "./vault-v2"

// Регрессия 1.0.1: предпроверка кандидатов (>= 4 новых вложений)
// считала непроверенные базовые ссылки удалёнными, и заметка с уже
// сохранённым фото/файлом переставала сохраняться при добавлении
// ещё вложений. Отсутствующими считаются только проверенные и не
// найденные ссылки вне базового манифеста.
const store = vi.hoisted(() => ({ objects: new Set<string>() }))
vi.mock("./cloud-client", () => ({
  putObject: async (id: string) => void store.objects.add(id),
  checkObjectsExist: async (ids: string[]) =>
    new Set(ids.filter(i => store.objects.has(i))),
  publishHead: async () => {},
  getObject: async () => { throw new Error("no") },
  getHead2: async () => ({ exists: false })
}))

const file = (n: number) => ({
  id: crypto.randomUUID(),
  name: n + ".txt",
  type: "text/plain",
  size: 1,
  data: base64(new Uint8Array([n]))
})
const image = (n: number) => ({
  id: crypto.randomUUID(),
  name: n + ".png",
  type: "image/png" as const,
  size: 1,
  data: base64(new Uint8Array([n]))
})

for (const added of [1, 4]) {
  it("сохраняется заметка с прежним файлом и новыми: " + added, async () => {
    const { session } = await createVault("correct horse battery staple")
    const first = await persistV2(session, {
      ...session.vault,
      notes: [{ ...newNote("x"), files: [file(1)] }]
    })
    const saved = first.vault.notes[0]
    await expect(persistV2(first, {
      ...first.vault,
      notes: [{
        ...saved,
        updated: saved.updated + 1,
        files: [...saved.files!,
          ...Array.from({ length: added }, (_, i) => file(i + 2))]
      }]
    })).resolves.toBeDefined()
  })
}

it("сохраняется заметка с прежним фото и ещё двумя", async () => {
  const { session } = await createVault("correct horse battery staple")
  const first = await persistV2(session, {
    ...session.vault,
    notes: [{ ...newNote("x"), images: [image(1)] }]
  })
  const saved = first.vault.notes[0]
  // Прежнее фото приходит ленивым (без байтов), новые — с байтами;
  // вместе с миниатюрами кандидатов >= 4, предпроверка включается.
  const lazySaved = { ...saved.images[0], data: undefined, thumb: undefined }
  await expect(persistV2(first, {
    ...first.vault,
    notes: [{
      ...saved,
      updated: saved.updated + 1,
      images: [lazySaved, image(2), image(3)],
      files: [file(4), file(5)]
    }]
  })).resolves.toBeDefined()
})

it("битая ссылка называет заметку и вложение и даёт убрать его", async () => {
  const { session } = await createVault("correct horse battery staple")
  const gone = {
    ...file(9), name: "пропавший.txt",
    data: undefined, objectId: crypto.randomUUID(), hash: "h"
  }
  await expect(persistV2(session, {
    ...session.vault,
    notes: [{ ...newNote("x"), title: "Моя заметка", files: [gone] }]
  })).rejects.toThrow(/Моя заметка.*пропавший\.txt.*Уберите это вложение/s)
})
