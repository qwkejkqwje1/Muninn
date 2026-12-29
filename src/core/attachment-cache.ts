import { LRU } from "./lru"
import { getObject } from "./cloud-client"
import { base64, type Session } from "./crypto"
import type { FileAttachment, ImageData, Vault } from "./models"
import { createThumbnailSafe } from "./thumbnails"
import { decryptObject } from "./vault-v2"
import { decryptCachedBlob } from "./object-cache"

// Полные вложения живут только в этом кэше (и в открытых заметках),
// а не во всём хранилище: openV2 их не скачивает.
const MAX_CACHE_BYTES = 50 * 1024 * 1024

const caches = new WeakMap<CryptoKey, LRU<ImageData>>()
let current: LRU<ImageData> | undefined
let imageKeys = new Map<string, string>()

function cacheFor(session: Session): LRU<ImageData> {
  let cache = caches.get(session.key)
  if (!cache) {
    cache = new LRU<ImageData>(MAX_CACHE_BYTES)
    caches.set(session.key, cache)
  }
  if (current !== cache) {
    current = cache
    imageKeys = new Map()
  }
  return cache
}

export function clearAttachmentCache(): void {
  current = undefined
  imageKeys.clear()
}

export function peekAttachment(imageId: string): ImageData | null {
  if (!current) return null
  return current.peek(imageKeys.get(imageId) ?? imageId)
}

export async function loadAttachment(
  session: Session,
  ref: ImageData
): Promise<ImageData> {
  if (ref.data) {
    // Оригинал уже в памяти: заодно достроим миниатюру старой
    // картинке, она сохранится при следующем persistV2.
    if (!ref.thumb && !ref.thumbObjectId) {
      const thumb = await createThumbnailSafe(ref)
      if (thumb) {
        ref.thumb = thumb
        ref.thumbType = "image/webp"
      }
    }
    return ref
  }

  const objectId = ref.objectId
  if (!objectId) {
    throw new Error("Нет ссылки на оригинал изображения.")
  }

  const cache = cacheFor(session)
  imageKeys.set(ref.id, objectId)

  const full = await cache.load(
    objectId,
    async () => {
      const bytes = await decryptCachedBlob(objectId,
        () => getObject(objectId),
        raw => decryptObject(session.key, objectId, "attachment", raw))
      const image: ImageData = {
        ...ref,
        data: base64(bytes),
        size: bytes.length
      }
      if (!image.thumb && !image.thumbObjectId) {
        const thumb = await createThumbnailSafe(image)
        if (thumb) {
          image.thumb = thumb
          image.thumbType = "image/webp"
        }
      }
      return image
    },
    image => image.size ?? image.data?.length ?? 0
  )

  // В заметке оставляем только миниатюру миграции: оригинал
  // удерживает LRU, а не каждая заметка в памяти.
  if (!ref.thumb && full.thumb) {
    ref.thumb = full.thumb
    ref.thumbType = "image/webp"
  }
  if (ref.size === undefined && full.size !== undefined) {
    ref.size = full.size
  }

  return { ...ref, data: full.data, size: full.size }
}

export async function loadFileAttachment(
  session: Session,
  file: FileAttachment
): Promise<Blob> {
  if (file.data) {
    const raw = Uint8Array.from(atob(file.data), c => c.charCodeAt(0))
    return new Blob([raw], { type: file.type || "application/octet-stream" })
  }
  if (!file.objectId) {
    throw new Error("Нет ссылки на зашифрованный файл.")
  }
  const objectId = file.objectId
  const bytes = await decryptCachedBlob(objectId,
    () => getObject(objectId),
    raw => decryptObject(session.key, objectId, "attachment", raw))
  return new Blob([bytes.slice().buffer], {
    type: file.type || "application/octet-stream"
  })
}

// Полная копия хранилища со всеми оригиналами: обязательна перед
// экспортом Obsidian и резервной копией .muninn. Любая ошибка
// загрузки прерывает операцию целиком, а не теряет картинки молча.
export async function hydrateVault(
  session: Session,
  vault: Vault,
  options: {
    includeDeleted?: boolean
    onProgress?: (done: number, total: number) => void
  } = {}
): Promise<Vault> {
  const notes = vault.notes.filter(
    note => options.includeDeleted || !note.deleted
  )
  const total = notes.reduce(
    (sum, note) => sum + note.images.length + (note.files?.length ?? 0),
    0
  )
  let done = 0
  options.onProgress?.(0, total)

  const hydratedNotes = []
  for (const note of vault.notes) {
    if (!options.includeDeleted && note.deleted) {
      hydratedNotes.push(note)
      continue
    }

    const images: ImageData[] = []
    for (const image of note.images) {
      try {
        const full = await loadAttachment(session, image)
        // Копия должна быть самодостаточной: миниатюру, которую ещё
        // не показывали, строим из оригинала.
        if (!full.thumb) {
          const thumb = await createThumbnailSafe(full)
          if (thumb) {
            Object.assign(full, { thumb, thumbType: "image/webp",
              thumbObjectId: undefined, thumbHash: undefined })
          }
        }
        images.push(full)
      } catch (error) {
        throw new Error(
          "Не удалось загрузить изображение «" + image.name + "»: " +
          (error instanceof Error ? error.message : "ошибка загрузки")
        )
      }
      done++
      options.onProgress?.(done, total)
    }
    // Файлы тоже часть копии: без байтов она не восстановит их.
    let files = note.files
    if (files?.length) {
      const loaded: FileAttachment[] = []
      for (const file of files) {
        try {
          const blob = await loadFileAttachment(session, file)
          loaded.push({ ...file, data: file.data ??
            base64(new Uint8Array(await blob.arrayBuffer())) })
        } catch (error) {
          throw new Error(
            "Не удалось загрузить файл «" + file.name + "»: " +
            (error instanceof Error ? error.message : "ошибка загрузки"))
        }
        done++
        options.onProgress?.(done, total)
      }
      files = loaded
    }
    hydratedNotes.push({ ...note, images, ...(files ? { files } : {}) })
  }

  return { ...vault, notes: hydratedNotes }
}
