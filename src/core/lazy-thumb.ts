// Миниатюры скачиваются, только когда оказываются рядом с экраном.
import { useEffect, useState } from "react"
import { getObject } from "./cloud-client"
import { base64 } from "./crypto"
import type { ImageData } from "./models"
import { decryptObject } from "./vault-v2"
import { decryptCachedBlob } from "./object-cache"

let key: CryptoKey | null = null

// 0.7: миниатюры по thumbObjectId переживают замену объектов
// заметок после синхронизации. Раньше thumb жил только на объекте
// ImageData: новый объект без thumb снова показывал плейсхолдер
// и перекачивал миниатюру — карточки мигали.
const thumbCache = new Map<string, string>()
const THUMB_CACHE_MAX = 512

export function getCachedThumb(image: ImageData): string | undefined {
  if (image.thumb) return image.thumb
  return image.thumbObjectId
    ? thumbCache.get(image.thumbObjectId)
    : undefined
}

export function rememberThumb(objectId: string, thumb: string): void {
  thumbCache.delete(objectId)
  thumbCache.set(objectId, thumb)
  while (thumbCache.size > THUMB_CACHE_MAX) {
    const oldest = thumbCache.keys().next().value
    if (oldest === undefined) break
    thumbCache.delete(oldest)
  }
}

export function clearThumbCache(): void {
  thumbCache.clear()
}
export function setThumbKey(next: CryptoKey) {
  key = next
}

export const vaultKey = () => key

export async function loadThumb(image: ImageData): Promise<void> {
  const id = image.thumbObjectId
  if (!key || !id || image.thumb || image.data) return
  const cached = thumbCache.get(id)
  if (cached) {
    image.thumb = cached
    return
  }
  try {
    image.thumb = base64(await decryptCachedBlob(id,
      () => getObject(id),
      raw => decryptObject(key!, id, "attachment", raw)))
    rememberThumb(id, image.thumb)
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
    const cached = thumbCache.get(id)
    if (cached) {
      image.thumb = cached
      redraw(n => n + 1)
      return
    }
    let alive = true
    const load = async () => {
      try {
        if (!key) return
        image.thumb = base64(await decryptCachedBlob(id,
          () => getObject(id),
          raw => decryptObject(key!, id, "attachment", raw)))
        rememberThumb(id, image.thumb)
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
