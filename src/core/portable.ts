import { markersToObsidian } from "./editor/inline-images"
import { zipSync, strToU8 } from "fflate"
import {
  bytes64,
  sealHeader,
  type Envelope,
  type Session
} from "./crypto"
import { noteTitle, type Vault } from "./models"
import { decryptObject, encryptObject, type RestoredSession } from "./vault-v2"
import { CloudError, getObject } from "./cloud-client"
import { decryptCachedBlob } from "./object-cache"
import { logDiag } from "./diag-log"
import type { VersionEntry } from "./history"
import {
  journal, readBackup, verifyBackupBytes,
  type BackupHistory, type BackupReport
} from "./backup-read"

export function downloadBlob(
  data: Blob,
  filename: string
) {
  const url = URL.createObjectURL(data)
  const a = document.createElement("a")

  a.href = url
  a.download = filename

  document.body.appendChild(a)
  a.click()
  a.remove()

  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function dateName() {
  return new Date().toISOString()
    .replace(/[:.]/g, "-")
}

export function backup(envelope: Envelope) {
  downloadBlob(
    new Blob(
      [JSON.stringify(envelope)],
      { type: "application/json" }
    ),
    "Muninn-" + dateName() + ".muninn"
  )
}

export type BackupProgress = (
  stage: string, done: number, total: number
) => void

// Версии истории и объекты, на которые они ссылаются. Совпадающие с
// текущими вложениями не дублируются: при восстановлении они
// перешифровываются из attachments/ (alias).
async function addHistory(
  session: Session, vault: Vault,
  files: Record<string, Uint8Array>, onProgress?: BackupProgress
): Promise<number> {
  const current = new Map<string, string>()
  for (const note of vault.notes) {
    for (const item of [...note.images, ...(note.files ?? [])]) {
      if (item.data && item.objectId) current.set(item.objectId, item.id)
    }
  }
  const notes: Record<string, VersionEntry[]> = {}
  const alias: Record<string, string> = {}
  const missing: BackupHistory["missing"] = []
  const jobs: { noteId: string; entry: VersionEntry }[] = []
  for (const note of vault.notes) {
    for (const entry of session.v2?.history?.[note.id] ?? []) {
      jobs.push({ noteId: note.id, entry })
    }
  }

  const fetched = new Map<string, Promise<boolean>>()
  const store = (id: string, kind: "note" | "attachment") => {
    let result = fetched.get(id)
    if (!result) {
      result = (async () => {
        try {
          const bytes = await decryptCachedBlob(id,
            () => getObject(id),
            async raw => {
              await decryptObject(session.key, id, kind, raw)
              return raw
            })
          files[`history/${id}.bin`] = bytes
          return true
        } catch (error) {
          // Сбой сети — не повреждение: копию не выдаём за полную.
          if (error instanceof CloudError && error.status !== 404 &&
              error.code !== "OBJECT_MISSING" &&
              error.code !== "INTEGRITY_ERROR") throw error
          return false
        }
      })()
      fetched.set(id, result)
    }
    return result
  }

  let done = 0
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const { noteId, entry } = jobs[next++]
      if (await store(entry.objectId, "note")) {
        const list = notes[noteId] || (notes[noteId] = [])
        list.push(entry)
        for (const ref of entry.refs) {
          const same = current.get(ref)
          if (same) alias[ref] = same
          else if (!await store(ref, "attachment")) {
            missing.push({ noteId, objectId: ref })
          }
        }
      } else {
        missing.push({ noteId, objectId: entry.objectId })
      }
      onProgress?.("История в копию", ++done, jobs.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker))

  let count = 0
  for (const list of Object.values(notes)) {
    list.sort((a, b) => a.at - b.at)
    count += list.length
  }
  const history: BackupHistory = { notes, alias, missing }
  files["history.bin"] = await encryptObject(
    session.key, "history", "backup",
    new TextEncoder().encode(JSON.stringify(history)))
  return count
}

/**
 * Пообъектная зашифрованная резервная копия без ограничения 16 МиБ:
 * каждая заметка и каждое вложение шифруются тем же ключом хранилища
 * (AES-256-GCM) и упаковываются в один .muninn.zip архив.
 */
export async function buildChunkedZipBytes(
  session: Session,
  hydratedVault: Vault,
  onProgress?: BackupProgress
): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const files: Record<string, Uint8Array> = {}
  const seal = async (id: string, value: unknown) => {
    files[id + ".bin"] = await encryptObject(
      session.key, id, "backup", enc.encode(JSON.stringify(value)))
  }

  await seal("folders", hydratedVault.folders)
  if (hydratedVault.searches?.length) {
    await seal("searches", hydratedVault.searches)
  }
  const { inboxKey, widgetKey, widgetCommands, sectionPrefs } = hydratedVault
  await seal("meta", { inboxKey, widgetKey, widgetCommands, sectionPrefs })

  let done = 0
  for (const note of hydratedVault.notes) {
    const cleanNote = {
      ...note,
      images: note.images.map(img => ({ ...img, data: undefined })),
      files: (note.files ?? []).map(f => ({ ...f, data: undefined }))
    }
    files[`notes/${note.id}.bin`] = await encryptObject(
      session.key, note.id, "note",
      enc.encode(JSON.stringify(cleanNote)))

    for (const item of [...note.images, ...(note.files ?? [])]) {
      if (!item.data) {
        throw new Error(
          "Вложение «" + item.name + "» не загружено: копия остановлена, " +
          "чтобы не выдать неполную за полную.")
      }
      files[`attachments/${item.id}.bin`] = await encryptObject(
        session.key, item.id, "attachment", bytes64(item.data))
    }
    onProgress?.("Упаковка заметок", ++done, hydratedVault.notes.length)
    if (done % 25 === 0) await new Promise(r => setTimeout(r))
  }

  const historyVersions = await addHistory(
    session, hydratedVault, files, onProgress)

  files["header.json"] = strToU8(JSON.stringify(
    await sealHeader(session.key, session.envelope), null, 2))
  files["manifest.json"] = strToU8(JSON.stringify({
    format: "muninn-backup-v2-zip",
    vaultId: hydratedVault.id,
    createdAt: Date.now(),
    noteCount: hydratedVault.notes.length,
    noteIds: hydratedVault.notes.map(n => n.id),
    damagedNoteIds: (session.v2?.damaged ?? []).map(d => d.entry.id),
    historyVersions
  }, null, 2))

  return zipSync(files, { level: 0 })
}

export async function backupChunkedZip(
  session: Session,
  hydratedVault: Vault,
  onProgress?: BackupProgress
) {
  logDiag("info", "Копия .muninn.zip: старт, заметок " +
    hydratedVault.notes.length)
  const archive = await buildChunkedZipBytes(
    session, hydratedVault, journal("Копия .muninn.zip", onProgress))
  logDiag("info", "Копия .muninn.zip: финиш, байт " + archive.byteLength)
  // 1.0.30: проверяем готовые байты до скачивания. Аварийный
  // экспорт не запрещаем, но честно сообщаем результат: отметку
  // «копия сделана» ставит вызывающий только при verified.
  const check = await verifyBackupBytes(archive)
  downloadBlob(
    new Blob([archive.slice().buffer], { type: "application/zip" }),
    "Muninn-" + dateName() + ".muninn.zip"
  )
  return { bytes: archive.byteLength, verified: check.ok,
    oversize: check.oversize, reason: check.reason }
}

/**
 * Восстановление зашифрованного пообъектного архива .muninn.zip
 * с проверкой мастер-пароля или ключа восстановления. Читает тем же
 * кодом, что и «Проверить копию». Неполный архив восстанавливается
 * только с явного согласия (acceptIncomplete).
 */
export async function restoreChunkedZip(
  zipBytes: Uint8Array,
  secret: string,
  recoveryMode = false,
  newPassword?: string,
  options: {
    onProgress?: BackupProgress
    acceptIncomplete?: (report: BackupReport) => boolean | Promise<boolean>
  } = {}
): Promise<RestoredSession> {
  if (recoveryMode && !newPassword) throw new Error("Задайте новый пароль.")
  const { report, data } = await readBackup(zipBytes, secret, {
    recoveryMode, newPassword, keepData: true, onProgress: options.onProgress
  })
  if (!data) throw new Error(report.fatal ?? "Архив не читается.")
  if (report.broken.length && !(await options.acceptIncomplete?.(report))) {
    throw new Error(
      "Архив неполный или повреждён, битых объектов: " +
      report.broken.length + ". Подробности — «Проверить копию».")
  }
  return {
    key: data.key,
    envelope: data.envelope,
    vault: data.vault,
    v2: {
      manifestId: null, generation: 0, noteObjects: {}, attachments: {},
      history: data.history
    },
    historyObjects: data.historyObjects
  }
}

function safeFolderPath(path: string) {
  return path.split("/").filter(part => part.trim()).map(safeName).join("/")
    || "Входящие"
}

function safeName(s: string) {
  let value = s
    .normalize("NFC")
    .replace(/[<>:"\/\\|?*\x00-\x1F#^\[\]]/g, "_")
    .slice(0, 75)
    .replace(/[. ]+$/g, "")
    .trim()

  if (!value || value === "." || value === "..") {
    value = "Заметка"
  }

  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value)) {
    value = "_" + value
  }

  return value
}

// ZIP экспорта отдельным результатом: импорт 0.2.0 проверяет
// round-trip на тех же байтах, что скачивает владелец.
export function buildObsidianZip(vault: Vault): Uint8Array {
  const files: Record<string, Uint8Array> = {}
  const names = new Set<string>()

  for (const n of vault.notes) {
    if (n.deleted) continue

    // Вложенность сохраняется: каждый сегмент пути чистится отдельно.
    const folder = n.archived
      ? "Архив"
      : safeFolderPath(n.folder || "Входящие")

    let title = safeName(noteTitle(n))

    let name = folder + "/" + title + ".md"
    let counter = 2

    while (names.has(name.toLowerCase())) {
      name = folder + "/" +
        title + " (" + counter++ + ").md"
    }

    names.add(name.toLowerCase())

    const frontmatter = [
      "---",
      "title: " + JSON.stringify(noteTitle(n)),
      "tags: " + JSON.stringify(n.tags),
      "created: " + new Date(n.created).toISOString(),
      "updated: " + new Date(n.updated).toISOString(),
      "muninn_id: " + n.id,
      "muninn_color: " + n.color,
      "muninn_pinned: " + n.pinned,
      "muninn_archived: " + n.archived,
      "muninn_folder: " + JSON.stringify(n.folder),
      // Напоминание: иначе round-trip экспорт→импорт его терял.
      ...(n.remindAt
        ? ["muninn_remind_at: " + new Date(n.remindAt).toISOString()]
        : []),
      "---",
      ""
    ].join("\n")

    const extOf = (type: string) =>
      type === "image/jpeg" ? "jpg"
      : type === "image/webp" ? "webp"
      : "png"

    // Картинки, вставленные в текст (Ctrl+V), встают на своё место,
    // остальные дописываются в конец, как раньше.
    const inline = markersToObsidian(n.body, id => {
      const found = n.images.find(image => image.id.toLowerCase() === id)
      return found ? found.id + "." + extOf(found.type) : null
    })

    let md = frontmatter + "\n" + inline.body

    for (const image of n.images) {
      const ext =
        image.type === "image/jpeg" ? "jpg"
        : image.type === "image/webp" ? "webp"
        : "png"

      const imageName = image.id + "." + ext

      if (!image.data) {
        throw new Error(
          "Изображение «" + image.name + "» не загружено: " +
          "экспорт остановлен, чтобы не потерять данные."
        )
      }

      files["Attachments/" + imageName] =
        bytes64(image.data)

      if (!inline.used.has(image.id.toLowerCase())) {
        md += "\n\n![[Attachments/" + imageName + "]]"
      }
    }

    for (const file of n.files ?? []) {
      if (!file.data) {
        throw new Error(
          "Вложение «" + file.name + "» не загружено: " +
          "экспорт остановлен, чтобы не потерять данные.")
      }
      const fileName = file.id + "-" + safeName(file.name)
      files["Attachments/" + fileName] = bytes64(file.data)
      md += "\n\n[[Attachments/" + fileName + "]]"
    }

    files[name] = strToU8(md)
  }

  // Пустые папки из реестра: каталог без файлов, как в Obsidian.
  for (const meta of vault.folders ?? []) {
    const dir = safeFolderPath(meta.path) + "/"
    if (!Object.keys(files).some(name => name.startsWith(dir))) {
      files[dir] = new Uint8Array(0)
    }
  }

  files[".muninn/manifest.json"] = strToU8(
    JSON.stringify({
      format: 1,
      exported: new Date().toISOString(),
      vault: vault.id,
      deletedNotesExcluded: true
    }, null, 2)
  )

  return zipSync(files, { level: 4 })
}

export function exportObsidian(vault: Vault) {
  downloadBlob(
    new Blob([buildObsidianZip(vault) as BlobPart],
      { type: "application/zip" }),
    "Muninn-Obsidian-" + dateName() + ".zip"
  )
}
