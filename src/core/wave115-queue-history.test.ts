import { describe, expect, it } from "vitest"

import type { V2State } from "./crypto"
import {
  SETTLE_MS, forceHistory, nextHistory, sanitizeHistory,
  withForcedHistory, type VersionEntry
} from "./history"
import { conflictLosers, mergeNotes } from "./merge"
import { mergeMeta } from "./merge-meta"
import { newNote, type Note, type Vault } from "./models"
import {
  restorePending, savePendingDelta, sealPendingDelta,
  type PendingDelta, type PendingStore
} from "./queue"
import { notePayloadHash } from "./vault-v2"

// Волна 1.0.15, пункты 5 и 9: base-meta в очереди и история версий.

const VAULT_ID = "11111111-1111-4111-8111-111111111111"
const HOUR = 3600 * 1000

const makeKey = () => crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])

function note(id: string, body: string, updated = 1): Note {
  return { ...newNote(body), id, title: "Заметка " + id, created: 1, updated }
}

function vaultOf(notes: Note[], extra: Partial<Vault> = {}): Vault {
  return { schemaVersion: 1, id: VAULT_ID, folders: [], notes, ...extra }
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

const inboxKeyOf = (mark: string) => ({
  publicPem: "pem-" + mark,
  wrappedPrivate: { iv: "iv-" + mark, cipher: "cipher-" + mark }
})

describe("1.0.15 п.5: base-meta в дельте очереди", () => {
  it("restore возвращает base.meta; mergeMeta после 409 не затирает чужую meta", async () => {
    const key = await makeKey()
    const a = note("a", "общая")
    const baseMeta = {
      searches: ["базовый"],
      sectionPrefs: { order: ["Работа"], icons: {} },
      inboxKey: inboxKeyOf("base"),
      widgetKey: { wrapped: { iv: "iv-w", cipher: "cipher-w" } },
      folders: [{ path: "Работа" }]
    }
    const base = await baseOf([a], "m1", 1)
    // Runtime-форма V2State.meta шире её типа (inboxKey кладёт
    // metaOf, folders — после правки координатора).
    base.meta = baseMeta as V2State["meta"]

    // Локально: правка заметки и свой поиск; sectionPrefs/inboxKey
    // локально не трогали (равны базе).
    const local = vaultOf([{ ...a, body: "офлайн-правка", updated: 2 }], {
      searches: ["базовый", "локальный"],
      sectionPrefs: { order: ["Работа"], icons: {} },
      inboxKey: inboxKeyOf("base"),
      widgetKey: baseMeta.widgetKey,
      folders: [{ path: "Работа" }]
    })
    const { store } = memoryStore()
    const delta = await savePendingDelta(key, {
      vault: local, base, changed: 0, savedAt: 1
    }, store)
    expect(delta.baseMeta).toEqual(baseMeta)

    // Другое устройство опубликовало поверх базы: свой порядок
    // разделов, ротация sealed-ключа, свой поиск.
    const remoteVault = vaultOf([{ ...a }], {
      searches: ["базовый", "чужой"],
      sectionPrefs: { order: ["Дом"], icons: {} },
      inboxKey: inboxKeyOf("remote"),
      widgetKey: baseMeta.widgetKey,
      folders: [{ path: "Работа" }, { path: "Дом" }]
    })
    const fresh = {
      vault: remoteVault,
      v2: await baseOf(remoteVault.notes, "m2", 2)
    }
    const restored = await restorePending(key, VAULT_ID, fresh, store)
    expect(restored).not.toBeNull()
    // База метаданных пережила перезапуск.
    expect(restored!.base.meta).toEqual(baseMeta)

    // Слияние при 409: чужие sectionPrefs/inboxKey не затираются
    // локальной stale-meta, поиски объединяются трёхсторонне.
    const mergedMeta = mergeMeta(
      restored!.base.meta as never, restored!.vault, remoteVault)
    expect(mergedMeta.sectionPrefs?.order).toEqual(["Дом"])
    expect(mergedMeta.inboxKey).toEqual(inboxKeyOf("remote"))
    expect(mergedMeta.searches?.sort()).toEqual(
      ["базовый", "локальный", "чужой"])
  })

  it("старая дельта без baseMeta читается; та же база — meta из свежего", async () => {
    const key = await makeKey()
    const a = note("a", "общая")
    const base = await baseOf([a], "m1", 1)
    const local = vaultOf([{ ...a, body: "офлайн", updated: 2 }])
    const { backing, store } = memoryStore()
    const delta = await savePendingDelta(key, {
      vault: local, base, changed: 0, savedAt: 1
    }, store)
    expect(delta.baseMeta).toBeUndefined()

    // Свежее новее базы и без meta: предка честно нет.
    const newer = {
      vault: vaultOf([{ ...a }]),
      v2: await baseOf([a], "m2", 2)
    }
    const restoredNewer = await restorePending(key, VAULT_ID, newer, store)
    expect(restoredNewer?.vault.notes[0].body).toBe("офлайн")
    expect(restoredNewer?.base.meta).toBeUndefined()

    // Свежее — та же база: его meta и есть предок.
    const sameBaseState = await baseOf([a], "m1", 1)
    sameBaseState.meta = { searches: ["базовый"] }
    const same = { vault: vaultOf([{ ...a }]), v2: sameBaseState }
    const restoredSame = await restorePending(key, VAULT_ID, same, store)
    expect(restoredSame?.base.meta).toEqual({ searches: ["базовый"] })
    expect(backing.size).toBeGreaterThan(0)
  })

  it("новая дельта с baseMeta: лишнее поле не ломает форму head", async () => {
    // Старый клиент читает head как PendingHead без baseMeta и
    // просто игнорирует поле: формат остаётся 2, заметки на месте.
    const key = await makeKey()
    const a = note("a", "общая")
    const delta: PendingDelta = {
      format: 2,
      vaultId: VAULT_ID,
      baseManifestId: "m1",
      baseGeneration: 1,
      changed: [{ ...a, body: "правка", updated: 2 }],
      removed: [],
      positions: { a: 0 },
      baseEntries: {},
      baseAttachments: {},
      meta: { folders: [] },
      baseMeta: { searches: ["базовый"] },
      changedCount: 1,
      savedAt: 1
    }
    const sealed = await sealPendingDelta(key, delta)
    expect(sealed.head.length).toBeGreaterThan(0)
    expect(Object.keys(sealed.notes)).toHaveLength(1)
  })
})

const entry = (
  n: number, at: number, extra: Partial<VersionEntry> = {}
): VersionEntry => ({ objectId: "o" + n, hash: "h" + n, at, refs: [], ...extra })

describe("1.0.15 п.9: история версий и перекос часов", () => {
  const NOW = 100 * 24 * HOUR

  it("at=now+1час: не вытесняет историю и не даёт ложную точку", () => {
    // Предыдущая запись только что попала в историю.
    const list = forceHistory([], entry(1, NOW - HOUR), NOW)
    // Версия с часами впереди на час, заменена сразу: без клампа
    // checkpoint (at - sup = 1 час) положил бы её в историю
    // последней навсегда.
    const next = nextHistory(list, entry(2, NOW + HOUR), NOW + 1000)
    expect(next.map(e => e.objectId)).toEqual(["o1"])
    // Принудительно — кладётся, но at прижат к now.
    const forced = forceHistory(list, entry(2, NOW + HOUR), NOW + 1000)
    expect(forced.map(e => e.objectId)).toEqual(["o1", "o2"])
    expect(forced[1].at).toBe(NOW + 1000)
  })

  it("at=now-1час при свежем persist: settle от persist, версии не плодятся", () => {
    // Часы устройства правки позади на час: updated старый, но
    // опубликована версия минуту назад — она не устоялась.
    const young = entry(1, NOW - HOUR, { persistedAt: NOW - 60 * 1000 })
    expect(nextHistory([], young, NOW)).toEqual([])
    // Та же версия, опубликованная давно, — устоявшаяся.
    const rested = entry(1, NOW - HOUR, { persistedAt: NOW - SETTLE_MS - 1 })
    expect(nextHistory([], rested, NOW)).toHaveLength(1)
    // Без persistedAt (старые записи) база — клампнутый at.
    expect(nextHistory([], entry(1, NOW - HOUR), NOW)).toHaveLength(1)
  })

  it("всплеск при часах позади: не больше одной записи за SETTLE_MS", () => {
    let list = nextHistory([], entry(1, NOW - HOUR), NOW)
    expect(list).toHaveLength(1)
    // Следующие промежуточные версии того же всплеска: at всё ещё
    // «старый», но spacing от sup их не пускает.
    list = nextHistory(list, entry(2, NOW - HOUR + 60 * 1000), NOW + 60 * 1000)
    list = nextHistory(list, entry(3, NOW - HOUR + 120 * 1000), NOW + 120 * 1000)
    expect(list.map(e => e.objectId)).toEqual(["o1"])
    // Через SETTLE_MS контрольная точка снова разрешена.
    list = nextHistory(
      list, entry(4, NOW - HOUR + SETTLE_MS), NOW + SETTLE_MS)
    expect(list.map(e => e.objectId)).toEqual(["o1", "o4"])
  })

  it("sanitizeHistory сортирует, дедуплицирует и клампит будущее", () => {
    const result = sanitizeHistory({
      n1: [
        entry(3, NOW + HOUR),
        entry(1, NOW - 2 * HOUR),
        entry(1, NOW - 2 * HOUR), // дубль objectId+hash
        { ...entry(9, NOW - HOUR), hash: "h1" }, // дубль hash
        entry(2, NOW - HOUR)
      ]
    }, new Set(["n1"]), NOW)
    expect(result.n1.map(e => e.objectId)).toEqual(["o1", "o2", "o3"])
    expect(result.n1[2].at).toBe(NOW)
  })

  it("слияние версий младше settle: оба родителя форсятся в историю", async () => {
    const base = note("a", "первая строка\nвторая", NOW - 60 * 1000)
    const local = {
      ...base, body: "первая строка, локально\nвторая", updated: NOW - 30 * 1000
    }
    const remote = {
      ...base, body: "первая строка\nвторая, удалённо", updated: NOW - 20 * 1000
    }
    const hashes = async (notes: Note[]) => Object.fromEntries(
      await Promise.all(notes.map(async n => [n.id, await notePayloadHash(n)])))
    const result = mergeNotes(
      { a: { hash: await notePayloadHash(base) } },
      [local], await hashes([local]),
      [remote], await hashes([remote]),
      new Map([["a", base]])
    )
    expect(result.conflicts).toEqual([])
    expect(result.combined).toEqual(["a"])

    // Оба родителя моложе settle: обычный nextHistory их отбросил бы.
    const localEntry = entry(1, local.updated, {
      hash: await notePayloadHash(local), persistedAt: local.updated
    })
    const remoteEntry = entry(2, remote.updated, {
      hash: await notePayloadHash(remote), persistedAt: remote.updated
    })
    expect(nextHistory([], localEntry, NOW)).toEqual([])
    const history = withForcedHistory(
      undefined, "a", [localEntry, remoteEntry], NOW)
    expect(history.a.map(e => e.objectId)).toEqual(["o1", "o2"])
  })

  it("проигравшая версия конфликта форсится, both — без проигравшего", async () => {
    const base = note("a", "база", NOW - 60 * 1000)
    const local = { ...base, title: "Локальный", updated: NOW - 30 * 1000 }
    const remote = { ...base, title: "Удалённый", updated: NOW - 20 * 1000 }
    const hashes = async (notes: Note[]) => Object.fromEntries(
      await Promise.all(notes.map(async n => [n.id, await notePayloadHash(n)])))
    const result = mergeNotes(
      { a: { hash: await notePayloadHash(base) } },
      [local], await hashes([local]),
      [remote], await hashes([remote]),
      new Map([["a", base]])
    )
    expect(result.conflicts).toHaveLength(1)
    const signature = result.conflicts[0].signature

    expect(conflictLosers(result, {})).toEqual([])
    const losers = conflictLosers(result, { [signature]: "local" })
    expect(losers).toHaveLength(1)
    expect(losers[0].loser).toBe("remote")

    const loserEntry = entry(2, remote.updated, {
      hash: await notePayloadHash(remote), persistedAt: remote.updated
    })
    const history = withForcedHistory(undefined, "a", [loserEntry], NOW)
    expect(history.a.map(e => e.objectId)).toEqual(["o2"])
  })
})
