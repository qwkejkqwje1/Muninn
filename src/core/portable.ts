import { markersToObsidian } from "./editor/inline-images"
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate"
import {
  base64,
  bytes64,
  envelopeSchema,
  unlockVault,
  type Envelope,
  type Session
} from "./crypto"
import { noteSchema, noteTitle, vaultSchema, type Note, type Vault } from "./models"
import { decryptObject, encryptObject } from "./vault-v2"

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

/**
 * Пообъектная зашифрованная резервная копия без ограничения 16 МиБ:
 * каждая заметка и каждое вложение шифруются тем же ключом хранилища
 * (AES-256-GCM) и упаковываются в один .muninn.zip архив.
 */
export async function buildChunkedZipBytes(
  session: Session,
  hydratedVault: Vault
): Promise<Uint8Array> {
  const enc = new TextEncoder()
  const files: Record<string, Uint8Array> = {
    "header.json": strToU8(JSON.stringify(session.envelope, null, 2)),
    "manifest.json": strToU8(
      JSON.stringify(
        {
          format: "muninn-backup-v2-zip",
          vaultId: hydratedVault.id,
          createdAt: Date.now(),
          noteCount: hydratedVault.notes.length
        },
        null,
        2
      )
    )
  }

  files["folders.bin"] = await encryptObject(
    session.key, "folders", "backup", enc.encode(JSON.stringify(hydratedVault.folders)))
  if (hydratedVault.searches?.length) {
    files["searches.bin"] = await encryptObject(
      session.key, "searches", "backup",
      enc.encode(JSON.stringify(hydratedVault.searches)))
  }

  for (const note of hydratedVault.notes) {
    const cleanNote = {
      ...note,
      images: note.images.map(img => ({ ...img, data: undefined })),
      files: (note.files ?? []).map(f => ({ ...f, data: undefined }))
    }
    const noteCipher = await encryptObject(
      session.key,
      note.id,
      "note",
      enc.encode(JSON.stringify(cleanNote))
    )
    files[`notes/${note.id}.bin`] = noteCipher

    for (const img of note.images) {
      if (!img.data) continue
      const raw = bytes64(img.data)
      files[`attachments/${img.id}.bin`] = await encryptObject(
        session.key,
        img.id,
        "attachment",
        raw
      )
    }
    for (const file of note.files ?? []) {
      if (!file.data) continue
      const raw = bytes64(file.data)
      files[`attachments/${file.id}.bin`] = await encryptObject(
        session.key,
        file.id,
        "attachment",
        raw
      )
    }
  }

  return zipSync(files, { level: 0 })
}

export async function backupChunkedZip(
  session: Session,
  hydratedVault: Vault
) {
  const archive = await buildChunkedZipBytes(session, hydratedVault)
  downloadBlob(
    new Blob([archive.slice().buffer], { type: "application/zip" }),
    "Muninn-" + dateName() + ".muninn.zip"
  )
}

/**
 * Восстановление зашифрованного пообъектного архива .muninn.zip
 * с проверкой мастер-пароля или ключа восстановления.
 */
export async function restoreChunkedZip(
  zipBytes: Uint8Array,
  secret: string,
  recoveryMode = false,
  newPassword?: string
): Promise<Session> {
  const dec = new TextDecoder("utf-8", { fatal: true })
  const entries = unzipSync(zipBytes)
  const headerRaw = entries["header.json"]
  const manifestRaw = entries["manifest.json"]
  if (!headerRaw || !manifestRaw) {
    throw new Error("Некорректный архив .muninn.zip (нет header.json или manifest.json).")
  }
  const header = envelopeSchema.parse(JSON.parse(strFromU8(headerRaw)))
  const meta = JSON.parse(strFromU8(manifestRaw)) as {
    format?: string
    vaultId?: string
    folders?: Vault["folders"]
  }
  if (meta.format !== "muninn-backup-v2-zip") {
    throw new Error("Неподдерживаемый формат резервного архива.")
  }

  const unlocked = await unlockVault(header, secret, recoveryMode, newPassword)
  const notes: Note[] = []

  for (const [path, bytes] of Object.entries(entries)) {
    if (!path.startsWith("notes/") || !path.endsWith(".bin")) continue
    const noteId = path.slice(6, -4)
    const plain = await decryptObject(unlocked.key, noteId, "note", bytes)
    const rawNote = JSON.parse(dec.decode(plain)) as Note

    for (const img of rawNote.images ?? []) {
      const attBytes = entries[`attachments/${img.id}.bin`]
      if (attBytes) {
        const raw = await decryptObject(unlocked.key, img.id, "attachment", attBytes)
        img.data = base64(raw)
        img.size = raw.byteLength
        img.objectId = undefined
        img.hash = undefined
      }
    }
    for (const f of rawNote.files ?? []) {
      const attBytes = entries[`attachments/${f.id}.bin`]
      if (attBytes) {
        const raw = await decryptObject(unlocked.key, f.id, "attachment", attBytes)
        f.data = base64(raw)
        f.size = raw.byteLength
        f.objectId = undefined
        f.hash = undefined
      }
    }
    notes.push(noteSchema.parse(rawNote))
  }

  if (typeof (meta as { noteCount?: number }).noteCount === "number" &&
      notes.length !== (meta as { noteCount?: number }).noteCount) {
    throw new Error("Архив неполный: часть заметок отсутствует.")
  }
  const folders = entries["folders.bin"]
    ? JSON.parse(dec.decode(await decryptObject(
        unlocked.key, "folders", "backup", entries["folders.bin"])))
    : meta.folders

  const searches = entries["searches.bin"]
    ? JSON.parse(dec.decode(await decryptObject(
        unlocked.key, "searches", "backup", entries["searches.bin"])))
    : undefined

  const vault = vaultSchema.parse({
    schemaVersion: 1,
    id: meta.vaultId || header.vaultId,
    notes,
    folders: folders ?? [],
    ...(Array.isArray(searches) && searches.length
      ? { searches: searches.slice(0, 30) } : {})
  })

  return {
    key: unlocked.key,
    envelope: unlocked.envelope,
    vault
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
