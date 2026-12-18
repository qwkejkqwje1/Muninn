import { zipSync, strToU8 } from "fflate"
import { bytes64, type Envelope } from "./crypto"
import { noteTitle, type Vault } from "./models"

function download(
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
  download(
    new Blob(
      [JSON.stringify(envelope)],
      { type: "application/json" }
    ),
    "Muninn-" + dateName() + ".muninn"
  )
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

export function exportObsidian(vault: Vault) {
  const files: Record<string, Uint8Array> = {}
  const names = new Set<string>()

  for (const n of vault.notes) {
    if (n.deleted) continue

    const folder = n.archived
      ? "Архив"
      : safeName(n.folder || "Входящие")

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
      "muninn_folder: " + JSON.stringify(n.folder),
      "---",
      ""
    ].join("\n")

    let md = frontmatter + "\n" + n.body

    for (const image of n.images) {
      const ext =
        image.type === "image/jpeg" ? "jpg"
        : image.type === "image/webp" ? "webp"
        : "png"

      const imageName = image.id + "." + ext

      files["Attachments/" + imageName] =
        bytes64(image.data)

      md += "\n\n![[Attachments/" + imageName + "]]"
    }

    files[name] = strToU8(md)
  }

  files[".muninn/manifest.json"] = strToU8(
    JSON.stringify({
      format: 1,
      exported: new Date().toISOString(),
      vault: vault.id,
      deletedNotesExcluded: true
    }, null, 2)
  )

  const zip = zipSync(files, { level: 4 })

  download(
    new Blob([zip], { type: "application/zip" }),
    "Muninn-Obsidian-" + dateName() + ".zip"
  )
}
