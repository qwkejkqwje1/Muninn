// Миниатюры скачиваются, только когда оказываются рядом с экраном.
import { useEffect, useState } from "react"
import { getObject } from "./cloud-client"
import { base64 } from "./crypto"
import type { ImageData } from "./models"
import { decryptObject } from "./vault-v2"

let key: CryptoKey | null = null
export function setThumbKey(next: CryptoKey) {
  key = next
}

export const vaultKey = () => key

export async function loadThumb(image: ImageData): Promise<void> {
  const id = image.thumbObjectId
  if (!key || !id || image.thumb || image.data) return
  try {
    image.thumb = base64(await decryptObject(
      key, id, "attachment", await getObject(id)))
  } catch {
    // остаётся плейсхолдер
  }
}

export function useLazyThumb(image: ImageData) {
  const [element, setElement] = useState<Element | null>(null)
  const [, redraw] = useState(0)

  useEffect(() => {
    const id = image.thumbObjectId
    if (!element || !id || image.thumb || image.data) return
    let alive = true
    const load = async () => {
      try {
        if (!key) return
        image.thumb = base64(await decryptObject(
          key, id, "attachment", await getObject(id)))
        if (alive) redraw(n => n + 1)
      } catch {
        // остаётся плейсхолдер, повтор при следующем показе
      }
    }
    if (typeof IntersectionObserver === "undefined") {
      void load()
      return () => { alive = false }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        observer.disconnect()
        void load()
      }
    }, { rootMargin: "300px" })
    observer.observe(element)
    return () => {
      alive = false
      observer.disconnect()
    }
  }, [element, image])

  return setElement
}
