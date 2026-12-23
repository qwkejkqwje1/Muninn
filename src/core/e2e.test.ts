// Сквозной тест: настоящий клиент, воркер и SQLite с миграциями.
// @ts-ignore
import { readdirSync, readFileSync } from "node:fs"
// @ts-ignore
import { createRequire } from "node:module"
// @ts-ignore
import { timingSafeEqual } from "node:crypto"
import { expect, it, vi } from "vitest"
// @ts-ignore
import worker from "../../worker/index.js"
import { connectCloud } from "./cloud-client"
import { rotateVaultKey } from "./crypto"
import { markCheckpoint } from "./history"
import { newNote } from "./models"
import { createV2, loadHeader, loadRemoteState, openV2, persistV2, reencryptHistory, loadNoteVersion } from "./vault-v2"
import { publishRekey } from "./cloud-client"
import { reconcile } from "./reconcile"
import { checkVault } from "./vault-check"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")

it("создание, правка, смена ключа с историей, повторное открытие", async () => {
  ;(crypto.subtle as any).timingSafeEqual ??= timingSafeEqual
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort()) sql.exec(readFileSync("migrations/" + f, "utf8"))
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
  const kv = new Map<string, Uint8Array>()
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

  const oldPass = "старый-пароль-123", newPass = "новый-пароль-1234"
  let { session } = await createV2(oldPass)
  const note = newNote("первая версия")
  session = await persistV2(session, { ...session.vault, notes: [note] })
  markCheckpoint(note.id)
  session = await persistV2(session, { ...session.vault, notes: [{ ...note, body: "вторая версия", updated: Date.now() + 1 }] })
  expect(session.v2!.history![note.id]).toHaveLength(1)

  const { session: rotated } = await rotateVaultKey(session.envelope, oldPass, newPass, session.vault)
  const history = await reencryptHistory(session, rotated.key)
  await persistV2(
    { ...rotated, v2: { manifestId: session.v2!.manifestId, generation: session.v2!.generation, noteObjects: {}, attachments: {}, history } },
    session.vault, undefined,
    (e, id, g) => publishRekey(e, id, g, rotated.envelope))

  const reopened = await openV2((await loadHeader())!, newPass)
  expect(reopened.vault.notes[0].body).toBe("вторая версия")
  const old = await loadNoteVersion(reopened, reopened.v2!.history![note.id][0])
  expect(old.body).toContain("первая версия")
  expect((await checkVault(reopened)).broken).toEqual([])
  await expect(openV2((await loadHeader())!, oldPass)).rejects.toThrow()

  // Два устройства правят разные абзацы одной заметки.
  const edit = (from: typeof reopened, body: string) => persistV2(from, {
    ...from.vault,
    notes: [{ ...from.vault.notes[0], body, updated: Date.now() }]
  })
  const start = await edit(reopened, "один\n\nдва")
  await edit(start, "ОДИН\n\nдва")
  await expect(edit(start, "один\n\nДВА")).rejects.toThrow()
  const remote = await loadRemoteState(start.key)
  const phone = [{ ...start.vault.notes[0], body: "один\n\nДВА", updated: Date.now() }]
  const result = await reconcile(start.key, start.v2, phone, remote)
  expect(result.conflicts).toEqual([])
  expect(result.merged[0].body).toBe("ОДИН\n\nДВА")
}, 60000)
