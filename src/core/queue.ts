import { openDB, type IDBPDatabase } from "idb"

import type { Note, Vault } from "./models"
import type { V2State } from "./crypto"
import { notePayloadHash } from "./vault-v2"

// Офлайн-очередь (0.3.0, Huginn): зашифрованная копия неотправленных
// правок в IndexedDB. Шифрование — ключом хранилища, тот же формат
// объекта AES-GCM с AAD muninn-v2:pending:<vaultId>, что и у облачных
// объектов. Расшифровать можно только после разблокировки, поэтому
// очередь переживает перезапуск, но не блокировку без пароля.
//
// Формат 2 (0.6.51): вместо снимка всего хранилища хранится дельта —
// только изменённые заметки + base entries для них + порядок и
// метаданные. Одна галочка на 5000 заметок — несколько КБ вместо
// ~10 МБ полного снимка, который шифровался после каждой правки.
// Раскладка в IndexedDB (база muninn-pending, store snapshots):
//   <vaultId>                  — head: зашифрованная дельта без заметок
//                                (base entries и метаданные внутри head)
//   <vaultId>:note:<hmac>      — одна изменённая заметка, зашифрована
//                                отдельно, AAD привязан к ключу записи
// Ключ записи заметки — HMAC от id заметки под подключом хранилища,
// а не plaintext id и не хэш содержимого: по ключам видно только сам
// факт и число неотправленных правок, но не какие заметки и не их
// отпечатки. Записи заметок и head фиксируются одной транзакцией
// IndexedDB: ключ записи стабилен, и одной лишь записи head последним
// недостаточно для отката перезаписи уже существующей заметки.
//
// Судьба notes/base при clearPending — явное решение: удаляется всё
// (head с base entries и все записи заметок этого хранилища), после
// успешной отправки зашифрованных заметок на устройстве не остаётся.
// Чужие хранилища не трогаются: префикс ключей включает vaultId.
//
// Ротация ключа: дельта под старым ключом новым не читается.
// Раньше она молча перезаписывалась первой же новой правкой —
// офлайн-правки второго устройства терялись без следа (аудит
// 1.0.0). Теперь нечитаемая очередь уводится в карантин
// (<vaultId>:quarantine:<время>:…) с сохранением байтов,
// restorePendingResult честно сообщает об этом наверх для
// видимого предупреждения, а новая очередь пишется рядом.
// clearPending карантин не трогает. На устройстве, где ротацию
// делали, App вызывает clearPending после публикации: там
// очередь читалась старым ключом и правки уже в облаке.
//
// Старый формат с полным vault (sealPending/savePending/loadPending)
// читается как раньше через restorePending; API seal/unseal сохранён
// для тестов. App пишет только дельту.

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface PendingSnapshot {
  vault: Vault
  base: V2State
  changed: number
  savedAt: number
}

function leanNote(note: Note): Note {
  // Миниатюры в очередь не кладём: они восстанавливаются из
  // thumbObjectId, а запись без них в разы меньше.
  return note.images.some(i => i.thumb)
    ? { ...note, images: note.images.map(i => ({ ...i, thumb: undefined })) }
    : { ...note }
}

async function sealBytes(
  key: CryptoKey, aad: string, value: unknown
): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      tagLength: 128,
      additionalData: encoder.encode(aad)
    },
    key,
    encoder.encode(JSON.stringify(value))
  ))

  const out = new Uint8Array(12 + cipher.length)
  out.set(iv)
  out.set(cipher, 12)
  return out
}

async function unsealBytes<T>(
  key: CryptoKey, aad: string, bytes: Uint8Array
): Promise<T> {
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12) as BufferSource,
      tagLength: 128,
      additionalData: encoder.encode(aad)
    },
    key,
    bytes.slice(12) as BufferSource
  )

  return JSON.parse(decoder.decode(plain)) as T
}

const headAad = (vaultId: string) => "muninn-v2:pending:" + vaultId
const noteAad = (vaultId: string, record: string) =>
  "muninn-v2:pending-note:" + vaultId + ":" + record
const noteRecordKey = (vaultId: string, record: string) =>
  vaultId + ":note:" + record

export async function sealPending(
  key: CryptoKey,
  vaultId: string,
  snapshot: PendingSnapshot
): Promise<Uint8Array> {
  const lean: PendingSnapshot = {
    ...snapshot,
    vault: {
      ...snapshot.vault,
      notes: snapshot.vault.notes.map(leanNote)
    }
  }
  return sealBytes(key, headAad(vaultId), lean)
}

export async function unsealPending(
  key: CryptoKey,
  vaultId: string,
  bytes: Uint8Array
): Promise<PendingSnapshot> {
  return unsealBytes<PendingSnapshot>(key, headAad(vaultId), bytes)
}

// --- Дельта (формат 2) ---

export type PendingMeta = Pick<
  Vault,
  "folders" | "searches" | "sectionPrefs" |
  "inboxKey" | "widgetKey" | "widgetCommands"
>

// База метаданных на момент последней синхронизации (1.0.15):
// общий предок для mergeMeta при 409 после перезапуска. Без неё
// restoredBase отдавал v2 без meta, mergeMeta получал base=undefined
// и локальная stale-meta затирала чужие sectionPrefs/searches/
// inboxKey/widgetKey. Поля — те же, что сливает merge-meta.ts,
// плюс folders (их слияние трёхсторонним станет, когда metaOf
// начнёт класть folders в V2State.meta; очередь их уже хранит и
// возвращает, если они там есть).
export type PendingBaseMeta = Pick<
  Vault, "searches" | "sectionPrefs" | "inboxKey" | "widgetKey"
> & { folders?: Vault["folders"] }

export interface PendingDelta {
  format: 2
  vaultId: string
  baseManifestId: string | null
  baseGeneration: number
  // Изменённые и новые заметки, локальные версии без миниатюр.
  changed: Note[]
  // Заметки, присутствовавшие в базе и отсутствующие локально
  // (жёсткое удаление из корзины; мягкое — обычная изменённая).
  removed: string[]
  // Позиция каждой изменённой заметки в локальном порядке: без
  // полного порядка одна правка остаётся несколькими КБ.
  positions: Record<string, number>
  // Полный локальный порядок — только если относительный порядок
  // общих с базой заметок изменился (перестановка вручную).
  order?: string[]
  // Base entries изменённых и удалённых заметок: по ним
  // трёхстороннее слияние отличает нашу правку от чужой.
  baseEntries: Record<string, V2State["noteObjects"][string]>
  // Ссылки на вложения изменённых заметок на момент базы.
  baseAttachments: Record<string, string>
  // Метаданные хранилища целиком: в V2State их нет, диффить не с чем.
  // Обычно это десятки записей папок и настроек разделов.
  meta: PendingMeta
  // 1.0.15: метаданные базы (общий предок для mergeMeta после
  // restore+409). Поле аддитивное: старая дельта без него читается
  // как раньше, старый клиент лишнее поле в head просто игнорирует
  // (формат остаётся 2, порчи нет).
  baseMeta?: PendingBaseMeta
  changedCount: number
  savedAt: number
}

// Head в IndexedDB: дельта без самих заметок, вместо них — ключи
// их записей. Содержимое заметок живёт только в note-записях.
interface PendingHead extends Omit<PendingDelta, "changed"> {
  noteRecords: { id: string; record: string }[]
}

// Подключ для HMAC ключей записей: доменно-разделённый AES-GCM PRF,
// как dedup-ключ в vault-v2, поэтому работает и с неизвлекаемым
// ключом доверенного устройства.
const pendingKeyCache = new WeakMap<CryptoKey, Promise<CryptoKey>>()
const PENDING_IV = new Uint8Array(12)
const PENDING_AAD = encoder.encode("muninn-v2-pending-key-v1")
const PENDING_SEED = encoder.encode("muninn-v2-pending-seed-v1")

function getPendingKey(vaultKey: CryptoKey): Promise<CryptoKey> {
  let cached = pendingKeyCache.get(vaultKey)
  if (!cached) {
    cached = (async () => {
      const prf = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: PENDING_IV, additionalData: PENDING_AAD },
        vaultKey,
        PENDING_SEED
      )
      const raw = await crypto.subtle.digest("SHA-256", prf)
      return crypto.subtle.importKey(
        "raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
      )
    })()
    pendingKeyCache.set(vaultKey, cached)
  }
  return cached
}

async function noteRecordId(
  key: CryptoKey, noteId: string
): Promise<string> {
  const hmacKey = await getPendingKey(key)
  const sig = new Uint8Array(await crypto.subtle.sign(
    "HMAC", hmacKey, encoder.encode("pending-note:" + noteId)
  ))
  return Array.from(sig.slice(0, 16), x =>
    x.toString(16).padStart(2, "0")).join("")
}

// Дельта локального состояния относительно базы последней успешной
// синхронизации. Изменённость — по хэшу payload, как в countChanged
// и слиянии; хэши неизменённых объектов берутся из identity-кэша
// notePayloadHash, поэтому повторные правки не сериализуют всё
// хранилище заново. Пакетами с уступкой главному потоку: цепочка
// микрозадач на тысячах заметок не давала отрисоваться правке.
export async function buildDelta(
  snapshot: PendingSnapshot
): Promise<PendingDelta> {
  const { vault, base } = snapshot
  const changed: Note[] = []
  const positions: Record<string, number> = {}
  const baseEntries: PendingDelta["baseEntries"] = {}
  const baseAttachments: Record<string, string> = {}
  const localIds = new Set(vault.notes.map(n => n.id))

  const BATCH = 128
  let lastYield = performance.now()
  for (let start = 0; start < vault.notes.length; start += BATCH) {
    const slice = vault.notes.slice(start, start + BATCH)
    const hashes = await Promise.all(slice.map(notePayloadHash))
    slice.forEach((note, i) => {
      const before = base.noteObjects[note.id]
      if (before && before.hash === hashes[i]) return
      changed.push(leanNote(note))
      positions[note.id] = start + i
      if (before) baseEntries[note.id] = before
      for (const image of note.images) {
        const ref = base.attachments[image.id]
        if (ref) baseAttachments[image.id] = ref
      }
      for (const file of note.files ?? []) {
        const ref = base.attachments[file.id]
        if (ref) baseAttachments[file.id] = ref
      }
    })
    // Уступаем главный поток по бюджету времени, а не на каждый
    // пакет: с тёплым identity-кэшем пакеты проходят за доли мс,
    // и принудительные таймеры стоили бы дольше самой работы.
    if (start + BATCH < vault.notes.length &&
        performance.now() - lastYield > 8) {
      await new Promise(r => setTimeout(r, 0))
      lastYield = performance.now()
    }
  }

  const removed: string[] = []
  for (const id of Object.keys(base.noteObjects)) {
    if (localIds.has(id)) continue
    removed.push(id)
    baseEntries[id] = base.noteObjects[id]
  }

  // Полный порядок нужен, только если общие с базой заметки
  // переставлены относительно друг друга; новая заметка сверху
  // описывается её позицией и порядок не тянет.
  const baseOrder = Object.keys(base.noteObjects)
    .filter(id => localIds.has(id))
  const localCommonOrder = vault.notes
    .map(n => n.id)
    .filter(id => id in base.noteObjects)
  const reordered = baseOrder.length !== localCommonOrder.length ||
    baseOrder.some((id, i) => id !== localCommonOrder[i])

  // База метаданных — из V2State.meta снимка (её кладут persistV2 и
  // loadRemoteState через metaOf). Тип V2State.meta уже, чем runtime:
  // inboxKey metaOf возвращает, folders пока нет — берём известные
  // поля, если они присутствуют, и клонируем от мутаций сессии.
  const rawBaseMeta = base.meta as PendingBaseMeta | undefined
  const baseMeta: PendingBaseMeta | undefined = rawBaseMeta
    ? structuredClone({
        searches: rawBaseMeta.searches,
        sectionPrefs: rawBaseMeta.sectionPrefs,
        inboxKey: rawBaseMeta.inboxKey,
        widgetKey: rawBaseMeta.widgetKey,
        ...(rawBaseMeta.folders ? { folders: rawBaseMeta.folders } : {})
      })
    : undefined

  return {
    format: 2,
    vaultId: vault.id,
    baseManifestId: base.manifestId,
    baseGeneration: base.generation,
    changed,
    removed,
    positions,
    ...(reordered ? { order: vault.notes.map(n => n.id) } : {}),
    baseEntries,
    baseAttachments,
    meta: {
      folders: vault.folders ?? [],
      searches: vault.searches,
      sectionPrefs: vault.sectionPrefs,
      inboxKey: vault.inboxKey,
      widgetKey: vault.widgetKey,
      widgetCommands: vault.widgetCommands
    },
    ...(baseMeta ? { baseMeta } : {}),
    changedCount: changed.length + removed.length,
    savedAt: snapshot.savedAt
  }
}

// Применить дельту поверх свежезагруженного состояния: неизменённые
// заметки — объекты свежего состояния как есть, изменённые —
// локальные версии из дельты, удалённые убраны, метаданные —
// локальные. Трёхсторонность обеспечивает не эта функция, а база
// из restorePending: следующий publish либо проходит поверх той же
// базы, либо даёт 409 и reconcile сливает по base hash.
export function applyDelta(delta: PendingDelta, fresh: Vault): Vault {
  if (delta.vaultId !== fresh.id)
    throw new Error("Дельта очереди от другого хранилища.")

  const removed = new Set(delta.removed)
  const changedById = new Map(delta.changed.map(n => [n.id, n]))
  const freshById = new Map(fresh.notes.map(n => [n.id, n]))

  let notes: Note[]
  if (delta.order) {
    const inOrder = new Set(delta.order)
    notes = delta.order
      .map(id => changedById.get(id) ?? freshById.get(id))
      .filter((n): n is Note => Boolean(n) && !removed.has(n!.id))
    // Заметки, появившиеся в свежем состоянии после базы, порядок
    // дельты не знает: они остаются в свежем относительном порядке
    // после известных, а не теряются.
    for (const note of fresh.notes) {
      if (!inOrder.has(note.id) && !removed.has(note.id) &&
          !changedById.has(note.id))
        notes.push(note)
    }
    for (const note of delta.changed) {
      if (!inOrder.has(note.id)) notes.push(note)
    }
  } else {
    notes = fresh.notes.filter(
      n => !removed.has(n.id) && !changedById.has(n.id))
    const inserts = delta.changed
      .map(note => ({ note, at: delta.positions[note.id] ?? notes.length }))
      .sort((a, b) => a.at - b.at)
    for (const { note, at } of inserts) {
      notes.splice(Math.max(0, Math.min(at, notes.length)), 0, note)
    }
  }

  return {
    ...fresh,
    notes,
    folders: delta.meta.folders ?? fresh.folders,
    searches: delta.meta.searches,
    sectionPrefs: delta.meta.sectionPrefs,
    inboxKey: delta.meta.inboxKey,
    widgetKey: delta.meta.widgetKey,
    widgetCommands: delta.meta.widgetCommands
  }
}

// Зашифровать дельту в записи хранилища: head + по записи на заметку.
// Экспортируется для тестов и замеров размера.
export async function sealPendingDelta(
  key: CryptoKey, delta: PendingDelta
): Promise<{ head: Uint8Array; notes: Record<string, Uint8Array> }> {
  const notes: Record<string, Uint8Array> = {}
  const noteRecords: PendingHead["noteRecords"] = []
  for (const note of delta.changed) {
    const record = await noteRecordId(key, note.id)
    noteRecords.push({ id: note.id, record })
    notes[noteRecordKey(delta.vaultId, record)] =
      await sealBytes(key, noteAad(delta.vaultId, record), note)
  }
  const { changed: _changed, ...rest } = delta
  const head = await sealBytes(key, headAad(delta.vaultId), {
    ...rest, noteRecords
  } satisfies PendingHead)
  return { head, notes }
}

// Хранилище очереди вынесено в интерфейс, чтобы логику можно было
// тестировать без IndexedDB. keys нужен дельте: подчищать записи
// заметок и удалять их в clearPending, не расшифровывая head
// (ключ к этому моменту может быть уже новым). Тестовые двойники
// без keys получают прежнее поведение: только head.
export interface PendingStore {
  get(id: string): Promise<Uint8Array | undefined>
  put(id: string, bytes: Uint8Array): Promise<void>
  delete(id: string): Promise<void>
  keys?(prefix?: string): Promise<string[]>
  readBatch?(ids: string[]): Promise<(Uint8Array | undefined)[]>
  // Для постоянного хранилища: все записи фиксируются вместе.
  putSnapshot?(id: string, sealed: Awaited<ReturnType<typeof sealPendingDelta>>): Promise<void>
}

let database: Promise<IDBPDatabase> | null = null

function db() {
  database ??= openDB("muninn-pending", 1, {
    upgrade(db) {
      db.createObjectStore("snapshots")
    }
  })
  return database
}

export const indexedDbPendingStore: PendingStore = {
  async putSnapshot(id, sealed) {
    // Шифрование завершено до открытия транзакции. Внутри ждём
    // только запросы этой транзакции, иначе IndexedDB её закроет.
    const tx = (await db()).transaction("snapshots", "readwrite")
    try {
      for (const [key, bytes] of Object.entries(sealed.notes)) {
        await tx.store.put(bytes, key)
      }
      await tx.store.put(sealed.head, id)
      await tx.done
    } catch (error) {
      // Ошибка вызова put может быть синхронной: откат нужен и тогда.
      try { tx.abort() } catch { /* транзакция уже завершилась */ }
      await tx.done.catch(() => {})
      throw error
    }
  },
  async get(id) {
    const value = await (await db()).get("snapshots", id)
    return value instanceof Uint8Array ? value : undefined
  },
  async put(id, bytes) {
    await (await db()).put("snapshots", bytes, id)
  },
  async delete(id) {
    await (await db()).delete("snapshots", id)
  },
  async readBatch(ids) {
    const tx = (await db()).transaction("snapshots", "readonly")
    const [items] = await Promise.all([Promise.all(ids.map(id => tx.store.get(id))), tx.done])
    return items.map(bytes => bytes instanceof Uint8Array ? bytes : undefined)
  },
  async keys(prefix) {
    const range = prefix ? IDBKeyRange.bound(prefix, prefix + "\uffff") : undefined
    const all = await (await db()).getAllKeys("snapshots", range)
    return all.filter((k): k is string => typeof k === "string")
  }
}

async function deleteNoteRecords(
  vaultId: string,
  store: PendingStore,
  keep: ReadonlySet<string> = new Set()
): Promise<void> {
  if (!store.keys) return
  const prefix = vaultId + ":note:"
  for (const id of await store.keys(prefix)) {
    if (id.startsWith(prefix) && !keep.has(id))
      await store.delete(id)
  }
}

export async function savePending(
  key: CryptoKey,
  snapshot: PendingSnapshot,
  store: PendingStore = indexedDbPendingStore
): Promise<void> {
  await store.put(
    snapshot.vault.id,
    await sealPending(key, snapshot.vault.id, snapshot)
  )
}

// Увести нечитаемую очередь в карантин: head и записи заметок
// переезжают под префикс <vaultId>:quarantine:<время>, байты не
// меняются. Возвращает число перенесённых записей.
export async function quarantinePending(
  vaultId: string,
  store: PendingStore = indexedDbPendingStore
): Promise<number> {
  const stamp = Date.now()
  const target = (id: string) => id === vaultId
    ? vaultId + ":quarantine:" + stamp
    : vaultId + ":quarantine:" + stamp +
      id.slice(vaultId.length)
  const ids = [vaultId]
  if (store.keys) {
    for (const id of await store.keys(vaultId + ":note:")) {
      if (id.startsWith(vaultId + ":note:")) ids.push(id)
    }
  }
  let moved = 0
  for (const id of ids) {
    const bytes = await store.get(id)
    if (!bytes) continue
    await store.put(target(id), bytes)
    await store.delete(id)
    moved++
  }
  return moved
}

// Записать дельту одной транзакцией, затем подчистить записи
// прежней дельты. Если прежний
// head этим ключом не читается (ротация на другом устройстве),
// прежняя очередь сначала уводится в карантин, а не стирается.
export async function savePendingDelta(
  key: CryptoKey,
  snapshot: PendingSnapshot,
  store: PendingStore = indexedDbPendingStore
): Promise<PendingDelta> {
  const existingHead = await store.get(snapshot.vault.id)
  if (existingHead) {
    try {
      await unsealBytes(key, headAad(snapshot.vault.id), existingHead)
    } catch {
      await quarantinePending(snapshot.vault.id, store)
    }
  }
  const delta = await buildDelta(snapshot)
  const sealed = await sealPendingDelta(key, delta)
  if (store.putSnapshot) {
    await store.putSnapshot(delta.vaultId, sealed)
  } else {
    // Совместимость с прежними тестовыми хранилищами в памяти.
    for (const [id, bytes] of Object.entries(sealed.notes))
      await store.put(id, bytes)
    await store.put(delta.vaultId, sealed.head)
  }
  await deleteNoteRecords(
    delta.vaultId, store, new Set(Object.keys(sealed.notes)))
  return delta
}

export async function loadPending(
  key: CryptoKey,
  vaultId: string,
  store: PendingStore = indexedDbPendingStore
): Promise<PendingSnapshot | null> {
  const bytes = await store.get(vaultId)
  if (!bytes) return null

  try {
    const value = await unsealBytes<PendingSnapshot | PendingHead>(
      key, headAad(vaultId), bytes)
    // Дельту без свежего состояния в полный снимок не развернуть:
    // для неё restorePending. Здесь — только legacy.
    if ((value as PendingHead).format === 2) return null
    return value as PendingSnapshot
  } catch {
    // Снимок не расшифровался этим ключом (другое хранилище или
    // повреждение): не трогаем его и не падаем при разблокировке.
    return null
  }
}

export interface RestoredPending {
  vault: Vault
  base: V2State
  changed: number
  savedAt: number
  format: 1 | 2
}

// База для восстановленной дельты. Неизменённые заметки взяты из
// свежего состояния, поэтому их base entries — свежие; изменённые
// и удалённые перебазируются от своих base entries, чтобы reconcile
// после 409 видел настоящий общий предок именно для них.
//
// Manifest/generation выбираются так, чтобы publish не затёр чужое
// молча:
// - свежее состояние — та же база, что у дельты: publish проходит
//   поверх неё как обычно;
// - свежее новее базы (чужое устройство опубликовало, пока мы были
//   офлайн): ожидаемый manifest — старый базовый, он не равен
//   текущему head, publish даёт 409 и reconcile сливает трёхсторонне;
// - свежее старше базы (initial snapshot из быстрого кэша отстал от
//   базы дельты): текущий head в облаке, скорее всего, и есть
//   базовый manifest, и publish поверх него прошёл бы, затерев
//   заметки, которых в отставшем снимке нет. Поэтому ожидаемый
//   manifest подменяется заведомо не совпадающим с head значением,
//   publish даёт 409, а reconcile подтягивает настоящее состояние.
function restoredBase(
  delta: PendingDelta, freshState: V2State | undefined
): V2State {
  const sameBase = Boolean(freshState) &&
    freshState!.manifestId === delta.baseManifestId &&
    freshState!.generation === delta.baseGeneration
  const freshOlder = Boolean(freshState) &&
    delta.baseGeneration > freshState!.generation
  const manifestId = sameBase || !freshOlder
    ? delta.baseManifestId
    : delta.baseManifestId?.startsWith("pending-stale:")
      ? delta.baseManifestId
      : "pending-stale:" + (delta.baseManifestId ?? "none") +
        ":" + delta.baseGeneration

  // База метаданных для mergeMeta при 409 (1.0.15): из дельты.
  // Старая дельта без baseMeta: если свежее состояние — та же база,
  // его meta и есть предок; если свежее новее, предка у нас нет и
  // честно отдаём undefined (прежнее поведение), а не подсовываем
  // свежую meta за базу — с ней stale-локальная всё равно победила бы.
  const meta = delta.baseMeta ??
    (sameBase ? freshState?.meta : undefined)

  return {
    manifestId,
    generation: delta.baseGeneration,
    // Spread: runtime-meta шире типа V2State.meta (inboxKey/folders),
    // mergeMeta читает их оттуда; тип расширит координатор в crypto.ts.
    ...(meta ? { meta: { ...meta } } : {}),
    noteObjects: {
      ...freshState?.noteObjects,
      ...delta.baseEntries
    },
    attachments: {
      ...freshState?.attachments,
      ...delta.baseAttachments
    },
    ...(freshState?.history ? { history: freshState.history } : {}),
    ...(freshState?.damaged ? { damaged: freshState.damaged } : {}),
    ...(freshState?.chunks ? { chunks: freshState.chunks } : {})
  }
}

// Восстановить очередь поверх свежезагруженного состояния.
// Legacy-снимок возвращается как раньше целиком: он самодостаточен,
// и его база честна при любом возрасте initial snapshot. Дельта
// применяется к свежему состоянию, база — по restoredBase.
export type RestorePendingResult =
  | { status: "none" }
  | { status: "restored"; value: RestoredPending }
  | { status: "unreadable"; quarantined: number }

// Нечитаемая очередь (чужой/старый ключ после ротации на другом
// устройстве, повреждение, пропавшая запись заметки) не стирается
// и не применяется молча: байты уводятся в карантин, а наверх
// уходит статус unreadable для видимого предупреждения.
export async function restorePendingResult(
  key: CryptoKey,
  vaultId: string,
  fresh: { vault: Vault; v2?: V2State },
  store: PendingStore = indexedDbPendingStore
): Promise<RestorePendingResult> {
  const bytes = await store.get(vaultId)
  if (!bytes) return { status: "none" }
  const unreadable = async (): Promise<RestorePendingResult> => ({
    status: "unreadable",
    quarantined: await quarantinePending(vaultId, store)
  })

  try {
    const value = await unsealBytes<PendingSnapshot | PendingHead>(
      key, headAad(vaultId), bytes)

    if ((value as PendingHead).format !== 2) {
      const legacy = value as PendingSnapshot
      if (legacy.vault.id !== vaultId) return unreadable()
      return {
        status: "restored",
        value: {
          vault: legacy.vault,
          base: legacy.base,
          changed: legacy.changed,
          savedAt: legacy.savedAt,
          format: 1
        }
      }
    }

    const head = value as PendingHead
    if (head.vaultId !== vaultId || fresh.vault.id !== vaultId)
      return unreadable()

    const changed: Note[] = []
    for (let i = 0; i < head.noteRecords.length; i += 8) {
      const batch = head.noteRecords.slice(i, i + 8)
      const ids = batch.map(({ record }) => noteRecordKey(vaultId, record))
      const values = store.readBatch ? await store.readBatch(ids)
        : await Promise.all(ids.map(id => store.get(id)))
      if (values.some(value => !value)) return unreadable()
      const notes = await Promise.all(batch.map(({ record }, j) =>
        unsealBytes<Note>(key, noteAad(vaultId, record), values[j]!)))
      if (notes.some((note, j) => note.id !== batch[j].id)) return unreadable()
      changed.push(...notes)
    }

    const { noteRecords: _noteRecords, ...rest } = head
    const delta: PendingDelta = { ...rest, changed }
    return {
      status: "restored",
      value: {
        vault: applyDelta(delta, fresh.vault),
        base: restoredBase(delta, fresh.v2),
        changed: delta.changedCount,
        savedAt: delta.savedAt,
        format: 2
      }
    }
  } catch {
    return unreadable()
  }
}

export async function restorePending(
  key: CryptoKey,
  vaultId: string,
  fresh: { vault: Vault; v2?: V2State },
  store: PendingStore = indexedDbPendingStore
): Promise<RestoredPending | null> {
  const result = await restorePendingResult(key, vaultId, fresh, store)
  return result.status === "restored" ? result.value : null
}

// Удалить очередь хранилища целиком: head (в нём base entries и
// метаданные) и все записи заметок. После успешной отправки и после
// ротации ключа зашифрованных заметок на устройстве не остаётся.
export async function clearPending(
  vaultId: string,
  store: PendingStore = indexedDbPendingStore
): Promise<void> {
  await store.delete(vaultId)
  await deleteNoteRecords(vaultId, store)
}
