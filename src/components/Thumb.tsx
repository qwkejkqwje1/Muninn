import { Image as ImageIcon } from "lucide-react"
import { getCachedThumb, useLazyThumb } from "../core/lazy-thumb"
import type { ImageData } from "../core/models"

// Миниатюра для карточек и списка редактора. Старой картинке без
// миниатюры показываем оригинал, если он уже в памяти, иначе
// честный плейсхолдер до ленивой генерации.
export function Thumb({
  image,
  className
}: {
  image: ImageData
  className?: string
}) {
  const watch = useLazyThumb(image)
  const thumb = getCachedThumb(image)
  if (thumb) {
    return (
      <img
        draggable={false}
        className={className}
        alt={image.name}
        loading="lazy"
        decoding="async"
        src={"data:image/webp;base64," + thumb}
      />
    )
  }
  if (image.data) {
    return (
      <img
        draggable={false}
        className={className}
        alt={image.name}
        loading="lazy"
        decoding="async"
        src={`data:${image.type};base64,${image.data}`}
      />
    )
  }
  return (
    <span
      ref={watch}
      className={(className ? className + " " : "") + "image-placeholder"}
      role="img"
      aria-label={image.name}
    >
      <ImageIcon size={28} />
    </span>
  )
}
