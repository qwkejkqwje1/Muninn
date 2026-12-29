import { useEffect } from "react"
import { putClipperTargets } from "../core/cloud-client"
import { base64 } from "../core/crypto"
import { buildSectionList } from "../core/navigation"
import { allFolderPaths } from "../core/organization/folder-ops"
import type { useVaultStore } from "./sync/use-vault-store"

// Публикует названия папок для клиппера. Сервер видит только шифротекст:
// ключ выводится из открытого ключа входящих, которого на сервере нет.
export function useExtensionClip({ vault }: {
  vault: ReturnType<typeof useVaultStore>["vault"]
}) {
  const pem = vault.inboxKey?.publicPem
  const folders = allFolderPaths(vault)
  const sections = buildSectionList(vault.notes.filter(n => !n.deleted), vault.folders)
    .sections.map(s => s.path).filter(p => !folders.includes(p))
  const list = JSON.stringify({ folders, sections })

  useEffect(() => {
    if (!pem) return
    const timer = setTimeout(() => {
      void (async () => {
        const enc = new TextEncoder()
        const hash = await crypto.subtle.digest("SHA-256", enc.encode("muninn-clipper-list:" + pem))
        const key = await crypto.subtle.importKey("raw", hash, "AES-GCM", false, ["encrypt"])
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(list))
        await putClipperTargets(base64(iv) + ":" + base64(new Uint8Array(cipher)))
      })().catch(() => {})
    }, 3000)
    return () => clearTimeout(timer)
  }, [pem, list])
}
