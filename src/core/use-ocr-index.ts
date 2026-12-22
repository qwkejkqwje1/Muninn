// Фоновое распознавание для поиска, по одной картинке. Оригиналы берутся
// мимо кэша на диске, результат сохраняется пачками по 10.
import { useEffect, useRef } from "react"
import { getObjectFresh } from "./cloud-client"
import { base64 } from "./crypto"
import type { ImageData, Vault } from "./models"
import { ocrEnabled, recognizeText, releaseOcr } from "./ocr"
import { backgroundPaused } from "./quota"
import { decryptObject } from "./vault-v2"

export function useOcrIndex(
  vault: Vault, key: CryptoKey, paused: boolean,
  apply: (transform: (v: Vault) => Vault) => Promise<unknown>
) {
  const latest = useRef({ vault, key, paused, apply })
  latest.current = { vault, key, paused, apply }
  const running = useRef(false)
  const alive = useRef(true)
  const skipped = useRef(new Set<string>())

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  useEffect(() => {
    if (running.current || paused || !ocrEnabled()) return
    const next = (done: Map<string, string>): ImageData | undefined =>
      latest.current.vault.notes.filter(n => !n.deleted).flatMap(n => n.images)
        .find(i => i.ocr === undefined && !done.has(i.id) && !skipped.current.has(i.id))
    if (!next(new Map())) return
    running.current = true
    void (async () => {
      const done = new Map<string, string>()
      let failures = 0
      const save = async () => {
        if (!done.size) return
        const found = new Map(done)
        await latest.current.apply(v => ({
          ...v,
          notes: v.notes.map(n => n.images.some(i => found.has(i.id))
            ? { ...n, images: n.images.map(i => found.has(i.id) ? { ...i, ocr: found.get(i.id) } : i) }
            : n)
        }))
        done.clear()
      }
      try {
        while (alive.current && failures < 3 && !latest.current.paused &&
               ocrEnabled() && !backgroundPaused()) {
          const image = next(done)
          if (!image) break
          try {
            const data = image.data ?? base64(await decryptObject(
              latest.current.key, image.objectId!, "attachment",
              await getObjectFresh(image.objectId!)))
            done.set(image.id, await recognizeText(`data:${image.type};base64,${data}`))
          } catch {
            failures++
            skipped.current.add(image.id)
          }
          if (done.size >= 10) await save()
          await new Promise(r => setTimeout(r, 300))
        }
        if (alive.current && !latest.current.paused) await save()
      } catch {
        // не сохранилось: попробуем при следующем изменении
      } finally {
        running.current = false
        releaseOcr()
      }
    })()
  }, [vault.notes, paused])
}
