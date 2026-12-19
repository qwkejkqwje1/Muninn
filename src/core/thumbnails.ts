import { base64, bytes64 } from "./crypto"
import type { ImageData } from "./models"

export const THUMBNAIL_MAX_SIDE = 320
export const THUMBNAIL_MAX_BYTES = 30000

// Чистый расчёт размера миниатюры: длинная сторона не больше max,
// пропорции сохраняются, увеличение не делается.
export function thumbnailSize(
  width: number,
  height: number,
  max = THUMBNAIL_MAX_SIDE
): { width: number; height: number } {
  if (
    !(width > 0 && height > 0) ||
    !Number.isFinite(width + height) ||
    !(max > 0)
  ) {
    throw new Error("Некорректный размер изображения.")
  }

  const scale = Math.min(1, max / Math.max(width, height))

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  }
}

async function renderThumbnail(
  blob: Blob,
  maxSide: number,
  maxBytes: number
): Promise<string> {
  const bitmap = await createImageBitmap(blob)

  try {
    const canvas = document.createElement("canvas")
    const size = thumbnailSize(bitmap.width, bitmap.height, maxSide)
    canvas.width = size.width
    canvas.height = size.height

    const context = canvas.getContext("2d")
    if (!context) {
      throw new Error("Canvas недоступен.")
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)

    // Снижаем качество, пока миниатюра не уложится в бюджет.
    for (let quality = 86; quality >= 6; quality -= 8) {
      const result = await new Promise<Blob | null>(resolve =>
        canvas.toBlob(resolve, "image/webp", quality / 100)
      )

      if (!result || result.type !== "image/webp") {
        throw new Error("WebP недоступен в этом браузере.")
      }

      if (result.size <= maxBytes) {
        return base64(new Uint8Array(await result.arrayBuffer()))
      }
    }

    throw new Error("Не удалось сделать миниатюру до 30 КБ.")
  } finally {
    bitmap.close()
  }
}

// Миниатюра WebP (base64) из полного изображения в памяти.
// Вызывающий решает, что делать при ошибке: добавление картинки
// и сохранение заметки из-за миниатюры падать не должны.
export async function createThumbnail(
  image: Pick<ImageData, "data" | "type">
): Promise<string> {
  if (!image.data) {
    throw new Error("Нет оригинала для миниатюры.")
  }

  const blob = new Blob(
    [bytes64(image.data) as BlobPart],
    { type: image.type }
  )

  return renderThumbnail(
    blob,
    THUMBNAIL_MAX_SIDE,
    THUMBNAIL_MAX_BYTES
  )
}

export async function createThumbnailSafe(
  image: Pick<ImageData, "data" | "type">
): Promise<string | undefined> {
  if (typeof createImageBitmap === "undefined") {
    return undefined
  }
  return createThumbnail(image).catch(() => undefined)
}
