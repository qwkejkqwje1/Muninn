import {
  useEffect,
  useRef,
  useState,
} from "react";

import {
  Camera,
  ImagePlus,
  Trash2,
  Check,
  X,
} from "lucide-react";

import {
  getImageQuality,
  IMAGE_QUALITY_LABELS,
  processImage,
  setImageQuality,
  type ImageQuality,
  type ProcessedImage,
} from "../core/image-processing";

import {
  formatBytes,
  MiB,
} from "../core/storage-usage";

interface PendingImage {
  id: string;
  name: string;
  preview: string;
  image: ProcessedImage;
}

interface ImageUploaderProps {
  availableSlots: number;

  maxOutputBytes?: number;

  onConfirm: (
    images: ProcessedImage[],
  ) => Promise<void>;

  onClose: () => void;
}

export function ImageUploader({
  availableSlots,
  maxOutputBytes = 2 * MiB,
  onConfirm,
  onClose,
}: ImageUploaderProps) {
  const galleryRef =
    useRef<HTMLInputElement>(null);

  const cameraRef =
    useRef<HTMLInputElement>(null);

  const [quality, setQuality] =
    useState<ImageQuality>(getImageQuality);

  const [items, setItems] =
    useState<PendingImage[]>([]);

  const [busy, setBusy] =
    useState(false);

  const [progress, setProgress] =
    useState("");

  const [errors, setErrors] =
    useState<string[]>([]);

  const urls = useRef(new Set<string>());

  const controller =
    useRef<AbortController | null>(null);

  const operationRunning =
    useRef(false);

  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;

    const activeUrls = urls.current;

    return () => {
      mounted.current = false;

      controller.current?.abort();

      for (const url of activeUrls) {
        URL.revokeObjectURL(url);
      }

      activeUrls.clear();
    };
  }, []);

  async function addFiles(
    files: FileList | File[],
  ) {
    if (operationRunning.current) {
      return;
    }

    const remaining = Math.max(
      0,
      availableSlots - items.length,
    );

    if (!remaining) {
      setErrors([
        "Достигнут лимит изображений.",
      ]);
      return;
    }

    const incoming = Array.from(files);

    const selected = incoming.slice(
      0,
      remaining,
    );

    if (!selected.length) {
      return;
    }

    const abortController =
      new AbortController();

    controller.current = abortController;

    operationRunning.current = true;

    setBusy(true);

    setErrors(
      incoming.length > remaining
        ? [
            "Часть файлов не добавлена: " +
            "достигнут лимит изображений.",
          ]
        : [],
    );

    try {
      for (
        let index = 0;
        index < selected.length;
        index++
      ) {
        const file = selected[index];

        if (
          abortController.signal.aborted ||
          !mounted.current
        ) {
          break;
        }

        setProgress(
          `Обработка ${index + 1} ` +
          `из ${selected.length}`,
        );

        try {
          const image = await processImage(
            file,
            {
              quality,
              maxOutputBytes,
              signal: abortController.signal,
            },
          );

          if (
            !mounted.current ||
            abortController.signal.aborted
          ) {
            break;
          }

          const preview =
            URL.createObjectURL(image.blob);

          urls.current.add(preview);

          const item: PendingImage = {
            id: crypto.randomUUID(),
            name: file.name,
            preview,
            image,
          };

          setItems(previous => [
            ...previous,
            item,
          ]);
        } catch (error) {
          if (
            abortController.signal.aborted
          ) {
            break;
          }

          if (!mounted.current) {
            break;
          }

          const message =
            error instanceof Error
              ? error.message
              : "Ошибка обработки.";

          setErrors(previous => [
            ...previous,
            `${file.name}: ${message}`,
          ]);
        }
      }
    } finally {
      operationRunning.current = false;

      if (mounted.current) {
        setProgress("");
        setBusy(false);
      }
    }
  }

  function removeImage(id: string) {
    const item = items.find(
      item => item.id === id,
    );

    if (!item) {
      return;
    }

    URL.revokeObjectURL(item.preview);
    urls.current.delete(item.preview);

    setItems(previous =>
      previous.filter(
        candidate => candidate.id !== id,
      ),
    );
  }

  async function confirm() {
    if (
      operationRunning.current ||
      items.length === 0
    ) {
      return;
    }

    if (items.length > availableSlots) {
      setErrors([
        "Количество изображений " +
        "превышает доступный лимит.",
      ]);
      return;
    }

    operationRunning.current = true;
    setBusy(true);
    setErrors([]);

    try {
      await onConfirm(
        items.map(item => item.image),
      );

      if (mounted.current) {
        onClose();
      }
    } catch (error) {
      if (mounted.current) {
        setErrors([
          error instanceof Error
            ? error.message
            : "Не удалось добавить изображения.",
        ]);
      }
    } finally {
      operationRunning.current = false;

      if (mounted.current) {
        setBusy(false);
      }
    }
  }

  const originalBytes = items.reduce(
    (total, item) =>
      total + item.image.originalBytes,
    0,
  );

  const storedBytes = items.reduce(
    (total, item) =>
      total + item.image.storedBytes,
    0,
  );

  const savedPercent = originalBytes
    ? Math.max(
        0,
        Math.round(
          100 -
            (storedBytes / originalBytes) *
              100,
        ),
      )
    : 0;

  return (
    <section
      className="image-uploader"
      aria-label="Добавление изображений"
      onDragOver={event => {
        event.preventDefault();
      }}
      onDrop={event => {
        event.preventDefault();

        void addFiles(
          event.dataTransfer.files,
        );
      }}
      onPaste={event => {
        const files = Array.from(
          event.clipboardData.files,
        ).filter(file =>
          file.type.startsWith("image/"),
        );

        if (files.length) {
          event.preventDefault();
          void addFiles(files);
        }
      }}
    >
      <header className="image-uploader__header">
        <strong>Добавить изображения</strong>

        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          aria-label="Закрыть"
        >
          <X size={20} />
        </button>
      </header>

      <input
        ref={galleryRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        onChange={event => {
          const files = Array.from(
            event.currentTarget.files ?? [],
          );

          event.currentTarget.value = "";

          void addFiles(files);
        }}
      />

      <input
        ref={cameraRef}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={event => {
          const files = Array.from(
            event.currentTarget.files ?? [],
          );

          event.currentTarget.value = "";

          void addFiles(files);
        }}
      />

      <div className="image-uploader__actions">
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            galleryRef.current?.click()
          }
        >
          <ImagePlus size={20} />
          Галерея
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() =>
            cameraRef.current?.click()
          }
        >
          <Camera size={20} />
          Камера
        </button>
      </div>

      <label className="image-uploader__quality">
        Качество новых изображений

        <select
          disabled={busy}
          value={quality}
          onChange={event => {
            const next = event.target.value as ImageQuality;
            setQuality(next);
            setImageQuality(next);
          }}
        >
          {(Object.keys(IMAGE_QUALITY_LABELS) as ImageQuality[]).map(value => (
            <option key={value} value={value}>
              {IMAGE_QUALITY_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      <p className="image-uploader__hint">
        {quality === "original"
          ? "Оригинал сохраняется как есть и может содержать сведения о месте съёмки и другие метаданные."
          : "Картинка будет сжата, оригинал не сохраняется. Выбор запоминается на этом устройстве."}
      </p>

      <p className="image-uploader__hint">
        Перетащите фотографии сюда или
        вставьте скриншот через Ctrl+V.
      </p>

      <div className="image-uploader__grid">
        {items.map(item => (
          <article
            key={item.id}
            className="image-uploader__item"
          >
            <img
              src={item.preview}
              alt={item.name}
            />

            <button
              type="button"
              className="image-uploader__remove"
              disabled={busy}
              onClick={() =>
                removeImage(item.id)
              }
              aria-label={
                `Удалить ${item.name}`
              }
            >
              <Trash2 size={16} />
            </button>

            <span>
              {formatBytes(
                item.image.storedBytes,
              )}
            </span>

            {item.image.savedPercent > 0 && (
              <small>
                −{item.image.savedPercent}%
              </small>
            )}
          </article>
        ))}
      </div>

      {items.length > 0 && (
        <div className="image-uploader__summary">
          <div>
            Выбрано: {items.length}
          </div>

          <div>
            {formatBytes(originalBytes)}
            {" → "}
            {formatBytes(storedBytes)}
          </div>

          {savedPercent > 0 && (
            <strong>
              Экономия {savedPercent}%
            </strong>
          )}
        </div>
      )}

      {progress && (
        <div role="status">
          {progress}

          <button
            type="button"
            onClick={() =>
              controller.current?.abort()
            }
          >
            Остановить
          </button>
        </div>
      )}

      {errors.length > 0 && (
        <div role="alert">
          {errors.map((error, index) => (
            <p key={index}>{error}</p>
          ))}
        </div>
      )}

      <footer className="image-uploader__footer">
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
        >
          Отмена
        </button>

        <button
          type="button"
          disabled={busy || !items.length}
          onClick={() => void confirm()}
        >
          <Check size={18} />

          Добавить
          {items.length
            ? ` (${items.length})`
            : ""}
        </button>
      </footer>
    </section>
  );
}
