import { useEffect, useState } from "react"
import { base64, bytes64 } from "../core/crypto"
import { encryptObject, decryptObject } from "../core/vault-v2-codec"
import { logDiag } from "../core/diag-log"

type Slot = "pinnedSections" | "openTabs" | "recentNotes"

// Отдельное пространство имён; не читаем и не стираем данные прежней версии.
// Не переносим названия разделов между разными хранилищами на одном ПК.
export function usePrivateList(vaultId: string, key: CryptoKey, slot: Slot, limit: number) {
  const id = `muninn.ui.v2.${vaultId}.${slot}`
  const [values, setValues] = useState<string[]>([])
  const [ready, setReady] = useState("")
  useEffect(() => {
    let active = true
    setReady("")
    const empty: string[] = []
    setValues(empty)
    void (async () => {
      const raw = localStorage.getItem(id)
      if (raw) {
        const bytes = await decryptObject(key, id, "ui", bytes64(raw))
        const list: unknown = JSON.parse(new TextDecoder().decode(bytes))
        if (!Array.isArray(list) || !list.every(v => typeof v === "string")) throw new Error()
        if (active) setValues(prev => prev === empty ? list.slice(0, limit) : prev)
      }
      if (active) setReady(id)
    })().catch(() => {
      // Если старую настройку не прочитали, не затираем её пустой.
      if (active) logDiag("error", `UI ${slot}: READ_FAILED`)
    })
    return () => { active = false }
  }, [id, key, limit, slot])
  useEffect(() => {
    if (ready !== id) return
    let active = true
    const data = new TextEncoder().encode(JSON.stringify(values.slice(0, limit)))
    void encryptObject(key, id, "ui", data).then(bytes => {
      if (active) localStorage.setItem(id, base64(bytes))
    }).catch(() => { if (active) logDiag("error", `UI ${slot}: WRITE_FAILED`) })
    return () => { active = false }
  }, [id, key, limit, ready, slot, values])
  return [values, setValues] as const
}
