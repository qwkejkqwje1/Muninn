import type { ImageData } from "../../core/models"
import type { Session } from "../../core/crypto"
import { X } from "lucide-react"
import { formatBytes, base64PayloadBytes } from "../../core/storage-usage"
import {
  Thumb,
  LoadProgress,
  useFullImage
} from "../Gallery"

export function EditorImage({
  session,
  image,
  onOpen,
  onDraw,
  onDelete,
  large,
  drawDisabled = false
}: {
  large: boolean
  session: Session
  image: ImageData
  onOpen: () => void
  onDraw: () => Promise<void>
  onDelete: () => void
  drawDisabled?: boolean
}) {
  // Полный размер догружается при открытии заметки; до этого
  // видна миниатюра и индикатор загрузки.
  const result = useFullImage(session, image)
  const size = image.size
    ?? result.full?.size
    ?? (image.data ? base64PayloadBytes(image.data) : 0)

  return (
    <div className={large ? "image-wrap is-large" : "image-wrap"}>
      <button
        type="button"
        className="image-open"
        title="Открыть изображение"
        onClick={onOpen}
      >
        {large && result.full?.data
          ? <img
              onLoad={e => e.currentTarget.classList.toggle(
                "is-small", e.currentTarget.naturalWidth < 400)}
              src={`data:${image.type};base64,${result.full.data}`}
              alt={image.name}
            />
          : <Thumb image={image} />}
      </button>

      <LoadProgress result={result} />

      <button
        type="button"
        className="image-draw"
        title={drawDisabled
          ? "Не более 10 изображений в заметке: удалите лишнее, чтобы разметить"
          : "Разметить"}
        disabled={drawDisabled}
        onClick={() => void onDraw()}
      >✎</button>
      <small className="image-size">
        {formatBytes(size)}
      </small>
      <button
        type="button"
        className="image-delete"
        aria-label="Убрать изображение" title="Убрать изображение"
        onClick={onDelete}
      >
        <X size={15} />
      </button>
    </div>
  )
}

export function InlineImage({
  session,
  image,
  onOpen
}: {
  session: Session
  image: ImageData
  onOpen: () => void
}) {
  // До загрузки оригинала видна миниатюра; потом — полный размер.
  const result = useFullImage(session, image)
  const full = result.full

  return (
    <button
      type="button"
      className="inline-image"
      title="Открыть изображение"
      onClick={onOpen}
    >
      {full?.data
        ? <img
            alt={image.name}
            src={`data:${full.type};base64,${full.data}`}
          />
        : <Thumb image={image} />}
    </button>
  )
}
