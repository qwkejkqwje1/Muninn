// Чтение .muninn.zip целиком в памяти: расшифровка и сверка манифеста,
// заметок, вложений и истории. Модуль ничего не пишет и не ходит в
// сеть — им пользуются и «Проверить копию», и восстановление.
import { strFromU8, Unzip, UnzipInflate, UnzipPassThrough } from "fflate"
import {
  base64, envelopeSchema, unwrapVaultKey, type Envelope
} from "./crypto"
import { logDiag } from "./diag-log"
import { sanitizeHistory, type VersionEntry } from "./history"
import {
  MAX_NOTES, noteSchema, noteTitle, vaultSchema, type Note, type Vault
} from "./models"
import { decryptObject, encryptObject, type RestoredObject } from "./vault-v2"

// Предел выбора архива на экране восстановления.
export const MAX_RESTORE_BYTES = 512 * 1024 * 1024

// 1.0.30: структурная проверка готовых байтов копии без пароля:
// размер в пределах восстановления, ZIP читается, header и
// манифест на месте и разбираются. Полная проверка с паролем —
// readBackup («Проверить копию»).
export async function verifyBackupBytes(
  zipBytes: Uint8Array
): Promise<{ ok: boolean; oversize: boolean; reason?: string }> {
  if (zipBytes.byteLength > MAX_RESTORE_BYTES)
    return { ok: false, oversize: true,
      reason: "Архив больше 512 МиБ: восстановление такой файл не примет." }
  try {
    const entries = await unzipChunked(zipBytes)
    if (!entries["header.json"] || !entries["manifest.json"])
      return { ok: false, oversize: false, reason: "В архиве нет header.json или manifest.json." }
    envelopeSchema.parse(JSON.parse(strFromU8(entries["header.json"])))
    const manifest = JSON.parse(strFromU8(entries["manifest.json"])) as
      { format?: unknown }
    if (manifest.format !== "muninn-backup-v2-zip")
      return { ok: false, oversize: false, reason: "Манифест копии не распознан." }
    return { ok: true, oversize: false }
  } catch {
    return { ok: false, oversize: false, reason: "Архив не читается." }
  }
}

export interface BackupHistory {
  notes: Record<string, VersionEntry[]>
  // objectId версии → id текущего вложения с теми же байтами.
  alias: Record<string, string>
  missing: { noteId: string; objectId: string }[]
}

export interface BrokenItem {
  kind: "заметка" | "вложение" | "версия" | "данные"
  id: string
  name: string
  reason: string
}

export interface BackupReport {
  // Архив не читается вовсе (обрезан, манифест, пароль).
  fatal?: string
  createdAt?: number
  notes: number
  trashed: number
  images: number
  files: number
  versions: number
  broken: BrokenItem[]
  warnings: string[]
}

export interface BackupData {
  key: CryptoKey
  envelope: Envelope
  vault: Vault
  history: Record<string, VersionEntry[]>
  historyObjects: RestoredObject[]
}

interface Manifest {
  format?: string
  vaultId?: string
  createdAt?: number
  folders?: Vault["folders"]
  noteCount?: number
  noteIds?: string[]
  damagedNoteIds?: string[]
  historyVersions?: number
}

type Progress = (stage: string, done: number, total: number) => void

// Ход долгой операции в журнале: начало этапа, каждые 10 %, конец.
// Только счётчики: имён и текста заметок в журнале нет.
export function journal(title: string, next?: Progress): Progress {
  const seen = new Map<string, number>()
  return (stage, done, total) => {
    const tenth = total ? Math.floor(done * 10 / total) : 10
    if (seen.get(stage) !== tenth) {
      seen.set(stage, tenth)
      logDiag("info", `${title}: ${stage}, ${done} / ${total}`)
    }
    next?.(stage, done, total)
  }
}

const pause = () => new Promise<void>(resolve => setTimeout(resolve))

// Распаковка кусками с уступкой UI: один синхронный unzipSync на
// архиве в десятки мегабайт морозил вкладку целиком.
async function unzipChunked(
  zipBytes: Uint8Array, onProgress?: Progress
): Promise<Record<string, Uint8Array>> {
  const entries: Record<string, Uint8Array> = {}
  const unzip = new Unzip(file => {
    const parts: Uint8Array[] = []
    let size = 0
    file.ondata = (error, chunk, final) => {
      if (error) throw error
      if (chunk?.length) {
        parts.push(chunk)
        size += chunk.length
      }
      if (final) {
        const whole = new Uint8Array(size)
        let offset = 0
        for (const part of parts) {
          whole.set(part, offset)
          offset += part.length
        }
        entries[file.name] = whole
      }
    }
    file.start()
  })
  unzip.register(UnzipPassThrough)
  unzip.register(UnzipInflate)
  const step = 4 * 1024 * 1024
  for (let at = 0; at < zipBytes.length; at += step) {
    const end = Math.min(at + step, zipBytes.length)
    unzip.push(zipBytes.subarray(at, end), end === zipBytes.length)
    onProgress?.("Распаковка архива", end, zipBytes.length)
    if (end < zipBytes.length) await pause()
  }
  return entries
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(v => typeof v === "string")

export async function readBackup(
  zipBytes: Uint8Array,
  secret: string,
  options: {
    recoveryMode?: boolean
    newPassword?: string
    keepData?: boolean
    onProgress?: Progress
  } = {}
): Promise<{ report: BackupReport; data?: BackupData }> {
  const report: BackupReport = {
    notes: 0, trashed: 0, images: 0, files: 0, versions: 0,
    broken: [], warnings: []
  }
  const fail = (fatal: string) => ({ report: { ...report, fatal } })
  const bad = (
    kind: BrokenItem["kind"], id: string, name: string, reason: string
  ) => void report.broken.push({ kind, id, name, reason })

  let entries: Record<string, Uint8Array>
  try {
    entries = await unzipChunked(zipBytes, options.onProgress)
  } catch {
    return fail("Архив не читается: файл обрезан, повреждён или это не ZIP.")
  }

  if (!entries["header.json"]) {
    return fail("В архиве нет header.json: это не копия Muninn или она обрезана.")
  }
  let header: Envelope
  try {
    header = envelopeSchema.parse(JSON.parse(strFromU8(entries["header.json"])))
  } catch {
    return fail("Повреждён header.json: без него ключ копии не получить.")
  }
  if (!entries["manifest.json"]) {
    return fail("В архиве нет манифеста (manifest.json).")
  }
  let manifest: Manifest
  try {
    manifest = JSON.parse(strFromU8(entries["manifest.json"])) as Manifest
    const count = manifest.noteCount
    if (manifest.format !== "muninn-backup-v2-zip" ||
        (count !== undefined && !(Number.isSafeInteger(count) && count >= 0)) ||
        (manifest.noteIds !== undefined && !isStringList(manifest.noteIds)) ||
        (manifest.damagedNoteIds !== undefined &&
          !isStringList(manifest.damagedNoteIds))) throw new Error()
  } catch {
    return fail("Повреждён манифест (manifest.json) или формат не поддерживается.")
  }
  if (manifest.vaultId && manifest.vaultId !== header.vaultId) {
    return fail("Манифест и заголовок относятся к разным хранилищам.")
  }
  report.createdAt = manifest.createdAt
  // Копии 0.6.62 и старше не содержат списка заметок и истории.
  const current = manifest.noteIds !== undefined

  let unlocked: { key: CryptoKey; envelope: Envelope }
  try {
    unlocked = await unwrapVaultKey(header, secret,
      options.recoveryMode, options.newPassword)
  } catch (error) {
    return fail(error instanceof Error && error.name !== "OperationError"
      ? error.message
      : "Неверный пароль или ключ восстановления (либо повреждён header.json).")
  }
  const { key } = unlocked
  const dec = new TextDecoder("utf-8", { fatal: true })
  const open = async (path: string, id: string, kind: string) => {
    const bytes = entries[path]
    if (!bytes) throw new Error("отсутствует в архиве")
    try {
      return await decryptObject(key, id, kind, bytes)
    } catch {
      throw new Error("не расшифровывается: данные повреждены")
    }
  }
  const reasonOf = (error: unknown) =>
    error instanceof Error ? error.message : "повреждено"

  const ids = new Set<string>(manifest.noteIds ?? [])
  for (const path of Object.keys(entries)) {
    if (path.startsWith("notes/") && path.endsWith(".bin")) {
      ids.add(path.slice(6, -4))
    }
  }

  const notes: Note[] = []
  // id вложения → цело ли оно (чтобы не считать дважды).
  const attachments = new Map<string, boolean>()
  let done = 0
  for (const noteId of ids) {
    try {
      const plain = await open(`notes/${noteId}.bin`, noteId, "note")
      const raw = JSON.parse(dec.decode(plain)) as Note
      if (raw.id !== noteId) throw new Error("ID внутри не совпадает с именем файла")
      const title = typeof raw.title === "string" && typeof raw.body === "string"
        ? noteTitle(raw) : "Без названия"

      // false — вложение восстановить нечем даже по ссылке в облаке.
      const load = async (
        item: { id: string; name: string; data?: string; size?: number
          objectId?: string; hash?: string },
        image: boolean
      ) => {
        try {
          const bytes = await open(
            `attachments/${item.id}.bin`, item.id, "attachment")
          if (!attachments.has(item.id)) {
            if (image) report.images++
            else report.files++
            attachments.set(item.id, true)
          }
          // Проверке нужна только расшифровка: байты не копим.
          item.data = options.keepData ? base64(bytes) : "AAAA"
          item.size = bytes.byteLength
          return true
        } catch (error) {
          attachments.set(item.id, false)
          bad("вложение", item.id,
            `${item.name} (заметка «${title}»)`, reasonOf(error))
          item.data = undefined
          return Boolean(item.objectId)
        }
      }
      const images = []
      for (const image of raw.images ?? []) {
        if (await load(image, true)) images.push(image)
      }
      raw.images = images
      const files = []
      for (const file of raw.files ?? []) {
        if (await load(file, false)) files.push(file)
      }
      if (raw.files) raw.files = files

      const parsed = noteSchema.safeParse(raw)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        bad("заметка", noteId, title,
          "не проходит проверку формата: " + issue.path.join("."))
      } else {
        report.notes++
        if (parsed.data.deleted) report.trashed++
        notes.push(parsed.data)
      }
    } catch (error) {
      bad("заметка", noteId, "название недоступно",
        error instanceof SyntaxError || error instanceof TypeError
          ? "содержимое не разбирается" : reasonOf(error))
    }
    options.onProgress?.("Проверка заметок", ++done, ids.size)
    if (done % 25 === 0) await pause()
  }

  const absent = (manifest.noteCount ?? ids.size) - ids.size
  for (let i = 0; i < Math.min(absent, MAX_NOTES); i++) {
    bad("заметка", "неизвестен", "название недоступно",
      "отсутствует в архиве (по манифесту заметок " + manifest.noteCount + ")")
  }
  for (const id of manifest.damagedNoteIds ?? []) {
    bad("заметка", id, "название недоступно",
      "была повреждена в облаке уже при создании копии и в неё не попала")
  }

  const section = async (name: string, required: boolean) => {
    if (!entries[name + ".bin"] && !required) return undefined
    try {
      return JSON.parse(dec.decode(
        await open(name + ".bin", name, "backup"))) as unknown
    } catch (error) {
      bad("данные", name + ".bin", name, reasonOf(error))
      return undefined
    }
  }
  const folders = await section("folders", current) ?? manifest.folders
  const searches = await section("searches", false)
  const meta = await section("meta", current) as Partial<Vault> | undefined

  let vault = vaultSchema.safeParse({
    ...(meta ?? {}),
    schemaVersion: 1,
    id: manifest.vaultId || header.vaultId,
    notes: [],
    folders: folders ?? [],
    ...(Array.isArray(searches) && searches.length
      ? { searches: searches.slice(0, 30) } : {})
  })
  if (!vault.success) {
    bad("данные", "meta", "папки и настройки", "не проходят проверку формата")
    vault = vaultSchema.safeParse({
      schemaVersion: 1, id: header.vaultId, notes: []
    })
  }
  if (!vault.success) return fail("Повреждён идентификатор хранилища.")
  if (notes.length > MAX_NOTES) return fail("Заметок больше предела " + MAX_NOTES + ".")

  // История.
  const history: Record<string, VersionEntry[]> = {}
  const objects = new Map<string, RestoredObject>()
  if (manifest.historyVersions === undefined) {
    report.warnings.push(
      "История версий в этой копии не сохранена: она сделана прежней версией.")
  } else {
    const stored = await section("history", true) as BackupHistory | undefined
    const clean = sanitizeHistory(stored?.notes, new Set(ids))
    const alias = stored?.alias ?? {}
    const total = Object.values(clean).reduce((n, list) => n + list.length, 0)
    if (stored && total !== manifest.historyVersions) {
      bad("версия", "history.bin", "история",
        `версий ${total}, по манифесту ${manifest.historyVersions}`)
    }
    for (const item of stored?.missing ?? []) {
      bad("версия", item.objectId, "заметка " + item.noteId,
        "объект был недоступен в облаке уже при создании копии")
    }

    const checked = new Map<string, boolean>()
    const check = async (
      id: string, kind: "note" | "attachment", noteId: string
    ) => {
      const known = checked.get(id)
      if (known !== undefined) return known
      let ok = false
      try {
        const source = Object.prototype.hasOwnProperty.call(alias, id)
          ? alias[id] : undefined
        if (source) {
          const plain = await open(
            `attachments/${source}.bin`, source, "attachment")
          if (options.keepData) objects.set(id, {
            id, kind, bytes: await encryptObject(key, id, kind, plain)
          })
        } else {
          const plain = await open(`history/${id}.bin`, id, kind)
          if (kind === "note") noteSchema.parse(JSON.parse(dec.decode(plain)))
          if (options.keepData) {
            objects.set(id, { id, kind, bytes: entries[`history/${id}.bin`] })
          }
        }
        ok = true
      } catch (error) {
        bad("версия", id, "заметка " + noteId,
          error instanceof Error && error.name === "Error"
            ? error.message : "содержимое не разбирается")
      }
      checked.set(id, ok)
      return ok
    }

    let seen = 0
    for (const [noteId, list] of Object.entries(clean)) {
      for (const entry of list) {
        let ok = await check(entry.objectId, "note", noteId)
        if (ok) {
          (history[noteId] || (history[noteId] = [])).push(entry)
          for (const ref of entry.refs) {
            if (!await check(ref, "attachment", noteId)) ok = false
          }
        }
        if (ok) report.versions++
        options.onProgress?.("Проверка истории", ++seen, total)
        if (seen % 25 === 0) await pause()
      }
    }
  }

  if (zipBytes.byteLength > MAX_RESTORE_BYTES) {
    report.warnings.push(
      "Архив больше 512 МиБ: экран восстановления такой файл не примет.")
  }

  return {
    report,
    ...(options.keepData ? {
      data: {
        key,
        envelope: unlocked.envelope,
        vault: { ...vault.data, notes },
        history,
        historyObjects: [...objects.values()]
      }
    } : {})
  }
}
