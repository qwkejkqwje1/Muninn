import { base64 } from "./crypto"
import { getImageQuality, processImage } from "./image-processing"
import type { ImageData } from "./models"
import { createThumbnailSafe } from "./thumbnails"

export async function toImage(dataUrl: string): Promise<ImageData> {
  const [head, body] = dataUrl.split(",")
  const type = /^data:(image\/[\w.+-]+);base64$/.exec(head)?.[1]
  if (!type) throw new Error("Не картинка")
  const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0))
  const img = await processImage(new File([bytes], "clip", { type }),
    { quality: getImageQuality(), maxOutputBytes: 2 * 1024 * 1024 })
  const image: ImageData = {
    id: crypto.randomUUID(), type: img.mime, name: "clip.webp",
    data: base64(new Uint8Array(await img.blob.arrayBuffer())), size: img.storedBytes
  }
  const thumb = await createThumbnailSafe(image)
  if (thumb) image.thumb = thumb
  return image
}

