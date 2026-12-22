import { useEffect, useRef, useState } from "react"
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ImageIcon,
  LoaderCircle,
  X
} from "lucide-react"
import {
  loadAttachment,
  peekAttachment
} from "../core/attachment-cache"
import { bytes64, type Session } from "../core/crypto"
import type { ImageData } from "../core/models"
import { downloadBlob } from "../core/portable"
import { useLazyThumb } from "../core/lazy-thumb"
import { recognizeText } from "../core/ocr"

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
  if (image.thumb) {
    return (
      <img
        className={className}
        alt={image.name}
        loading="lazy"
        src={"data:image/webp;base64," + image.thumb}
      />
    )
  }
  if (image.data) {
    return (
      <img
        className={className}
        alt={image.name}
        loading="lazy"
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

export interface FullImageResult {
  full: ImageData | undefined
  error: boolean
  retry: () => void
}

// Догрузка полного размера одного вложения с индикатором и повтором.
export function useFullImage(
  session: Session,
  image: ImageData
): FullImageResult {
  const [full, setFull] = useState<ImageData | undefined>(
    () => image.data ? image : peekAttachment(image.id) ?? undefined
  )
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const imageRef = useRef(image)
  imageRef.current = image

  useEffect(() => {
    let active = true
    setError(false)
    if (!imageRef.current.data && !peekAttachment(image.id)) {
      setFull(undefined)
    }

    loadAttachment(session, imageRef.current)
      .then(loaded => {
        if (active) setFull(loaded)
      })
      .catch(() => {
        if (active) setError(true)
      })

    return () => {
      active = false
    }
    // Перезагрузка только при смене вложения или ручном повторе,
    // а не при каждом обновлении объекта заметки.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.key, image.id, image.objectId, attempt])

  return {
    full: full?.id === image.id ? full : undefined,
    error,
    retry: () => setAttempt(value => value + 1)
  }
}

export function LoadProgress({
  result
}: {
  result: FullImageResult
}) {
  if (result.error) {
    return (
      <button
        type="button"
        className="image-retry"
        onClick={event => {
          event.stopPropagation()
          result.retry()
        }}
      >
        Повторить
      </button>
    )
  }
  if (!result.full) {
    return (
      <span className="image-loading" aria-label="Загрузка изображения">
        <LoaderCircle className="spin" size={22} />
      </span>
    )
  }
  return null
}

export default function Gallery({
  session,
  images,
  index,
  close
}: {
  session: Session
  images: ImageData[]
  index: number
  close: () => void
}) {
  const [at, setAt] = useState(index)
  const [zoom, setZoom] = useState(false)
  const touchStart = useRef(0)
  const [text, setText] = useState<{ id: string; value: string } | null>(null)
  const [reading, setReading] = useState(false)
  const lastTap = useRef(0)

  const image = images[Math.min(at, images.length - 1)]
  const result = useFullImage(session, image)
  const full = result.full

  function move(direction: number) {
    setZoom(false)
    setAt(value =>
      (value + direction + images.length) % images.length
    )
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // Галерея поверх редактора: Esc закрывает только её.
        event.preventDefault()
        event.stopImmediatePropagation()
        close()
      }
      if (event.key === "ArrowRight") move(1)
      if (event.key === "ArrowLeft") move(-1)
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  })

  if (!image) return null

  return (
    <div
      className="gallery"
      role="dialog"
      aria-label="Просмотр изображений"
      onClick={event => {
        if (event.target === event.currentTarget) close()
      }}
      onTouchStart={event => {
        touchStart.current = event.touches[0].clientX
      }}
      onTouchEnd={event => {
        const dx =
          event.changedTouches[0].clientX - touchStart.current
        if (Math.abs(dx) > 55) move(dx < 0 ? 1 : -1)
      }}
    >
      <header className="gallery-header">
        <span>{at + 1} / {images.length}</span>
        <div className="spacer" />
        <button
          type="button"
          disabled={!full?.data || reading}
          title="Извлечь текст"
          onClick={async () => {
            if (!full?.data) return
            setReading(true)
            try {
              const found = await recognizeText(`data:${full.type};base64,${full.data}`)
              setText({ id: image.id, value: found || "Текст не найден." })
            } catch {
              setText({ id: image.id, value: "Не удалось распознать. Проверьте связь." })
            } finally {
              setReading(false)
            }
          }}
        >
          {reading ? <LoaderCircle className="spin" size={20} /> : "Aa"}
        </button>
        <button
          type="button"
          disabled={!full?.data}
          title="Скачать оригинал"
          onClick={() => {
            if (!full?.data) return
            const ext = image.type === "image/jpeg"
              ? "jpg"
              : image.type.split("/")[1]
            const name = image.name.replace(/\.[^.]+$/, "") + "." + ext
            downloadBlob(
              new Blob(
                [bytes64(full.data) as BlobPart],
                { type: image.type }
              ),
              name
            )
          }}
        >
          <Download size={20} />
        </button>
        <button type="button" title="Закрыть" onClick={close}>
          <X size={20} />
        </button>
      </header>

      {images.length > 1 && (
        <>
          <button
            type="button"
            className="gallery-prev"
            title="Предыдущее"
            onClick={() => move(-1)}
          >
            <ChevronLeft size={28} />
          </button>
          <button
            type="button"
            className="gallery-next"
            title="Следующее"
            onClick={() => move(1)}
          >
            <ChevronRight size={28} />
          </button>
        </>
      )}

      {text?.id === image.id && (
        <div className="gallery-text">
          <textarea readOnly value={text.value} aria-label="Текст с картинки" />
          <button type="button" onClick={() => void navigator.clipboard.writeText(text.value)}>
            Копировать
          </button>
          <button type="button" onClick={() => setText(null)}>Скрыть</button>
        </div>
      )}

      {full?.data ? (
        <img
          className="gallery-image"
          alt={image.name}
          style={{ transform: zoom ? "scale(2)" : undefined }}
          onClick={() => {
            const now = Date.now()
            if (now - lastTap.current < 350) setZoom(!zoom)
            lastTap.current = now
          }}
          src={`data:${full.type};base64,${full.data}`}
        />
      ) : (
        <div className="gallery-loading">
          <Thumb image={image} className="gallery-image" />
          <LoadProgress result={result} />
        </div>
      )}
    </div>
  )
}
