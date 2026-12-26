export type ImageQuality =
  | "economy"
  | "balanced"
  | "high"
  | "original";

export type ImageMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp";

export interface ImageProcessingOptions {
  quality: ImageQuality;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  maxPixels?: number;
  signal?: AbortSignal;
}

export interface ProcessedImage {
  blob: Blob;
  mime: ImageMime;
  width: number;
  height: number;
  originalBytes: number;
  storedBytes: number;
  savedBytes: number;
  savedPercent: number;
  optimized: boolean;
}

const MiB = 1024 * 1024;

// Качество новых картинок — настройка этого устройства (0.10).
// Умолчание прежнее: «Сбалансированное» (до 2048 px, WebP 84%),
// оригинал при этом не сохраняется. Выбор честно показан в
// Настройках и в загрузчике; применяется во всех путях загрузки.
const QUALITY_KEY = "muninn.imageQuality";

export const IMAGE_QUALITY_LABELS: Record<ImageQuality, string> = {
  economy: "Экономия пространства — до 1280 px, WebP 72%",
  balanced: "Сбалансированное — до 2048 px, WebP 84%",
  high: "Высокое качество — до 3072 px, WebP 92%",
  original: "Оригинал — без сжатия и изменения размера"
};

export function getImageQuality(): ImageQuality {
  try {
    const value = localStorage.getItem(QUALITY_KEY);
    if (value === "economy" || value === "balanced" ||
        value === "high" || value === "original") {
      return value;
    }
  } catch {
    // Без localStorage просто действует умолчание.
  }
  return "balanced";
}

export function setImageQuality(quality: ImageQuality) {
  try {
    localStorage.setItem(QUALITY_KEY, quality);
  } catch {
    // Настройка не сохранится, загрузка от этого не ломается.
  }
}


const PRESETS = {
  economy: {
    maxSide: 1280,
    quality: 0.72,
  },
  balanced: {
    maxSide: 2048,
    quality: 0.84,
  },
  high: {
    maxSide: 3072,
    quality: 0.92,
  },
} as const;

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException(
      "Обработка отменена",
      "AbortError",
    );
  }
}

function isSupportedMime(
  mime: string,
): mime is ImageMime {
  return (
    mime === "image/jpeg" ||
    mime === "image/png" ||
    mime === "image/webp"
  );
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(
            new Error(
              "Не удалось обработать изображение.",
            ),
          );
          return;
        }

        resolve(blob);
      },
      "image/webp",
      quality,
    );
  });
}

function makeResult(
  blob: Blob,
  width: number,
  height: number,
  originalBytes: number,
  optimized: boolean,
): ProcessedImage {
  if (!isSupportedMime(blob.type)) {
    throw new Error(
      "Браузер создал неподдерживаемый формат.",
    );
  }

  const savedBytes = Math.max(
    0,
    originalBytes - blob.size,
  );

  return {
    blob,
    mime: blob.type,
    width,
    height,
    originalBytes,
    storedBytes: blob.size,
    savedBytes,
    savedPercent: originalBytes
      ? Math.round(
          (savedBytes / originalBytes) * 100,
        )
      : 0,
    optimized,
  };
}

export async function processImage(
  file: File,
  options: ImageProcessingOptions,
): Promise<ProcessedImage> {
  const maxInputBytes =
    options.maxInputBytes ?? 25 * MiB;

  const maxOutputBytes =
    options.maxOutputBytes ?? 2 * MiB;

  const maxPixels =
    options.maxPixels ?? 40_000_000;

  abortIfNeeded(options.signal);

  if (!isSupportedMime(file.type)) {
    throw new Error(
      "Поддерживаются JPG, PNG и WebP.",
    );
  }

  if (file.size === 0) {
    throw new Error("Файл пуст.");
  }

  if (file.size > maxInputBytes) {
    throw new Error(
      "Исходное изображение слишком большое.",
    );
  }

  let bitmap: ImageBitmap;

  try {
    bitmap = await createImageBitmap(file, {
      imageOrientation: "from-image",
    });
  } catch {
    throw new Error(
      "Не удалось открыть изображение.",
    );
  }

  try {
    abortIfNeeded(options.signal);

    if (
      bitmap.width <= 0 ||
      bitmap.height <= 0
    ) {
      throw new Error(
        "Некорректный размер изображения.",
      );
    }

    if (
      bitmap.width * bitmap.height >
      maxPixels
    ) {
      throw new Error(
        "Слишком высокое разрешение фотографии.",
      );
    }

    if (options.quality === "original") {
      if (file.size > maxOutputBytes) {
        throw new Error(
          "Оригинал превышает лимит. " +
          "Выберите оптимизацию.",
        );
      }

      return makeResult(
        file,
        bitmap.width,
        bitmap.height,
        file.size,
        false,
      );
    }

    const preset = PRESETS[options.quality];

    let maxSide: number = preset.maxSide;
    let quality: number = preset.quality;

    const canvas =
      document.createElement("canvas");

    const context = canvas.getContext("2d", {
      alpha: true,
    });

    if (!context) {
      throw new Error(
        "Обработка изображений недоступна.",
      );
    }

    try {
      for (let attempt = 0; attempt < 7; attempt++) {
        abortIfNeeded(options.signal);

        const scale = Math.min(
          1,
          maxSide /
            Math.max(
              bitmap.width,
              bitmap.height,
            ),
        );

        const width = Math.max(
          1,
          Math.round(bitmap.width * scale),
        );

        const height = Math.max(
          1,
          Math.round(bitmap.height * scale),
        );

        canvas.width = width;
        canvas.height = height;

        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";

        context.drawImage(
          bitmap,
          0,
          0,
          width,
          height,
        );

        const blob = await encodeCanvas(
          canvas,
          quality,
        );

        abortIfNeeded(options.signal);

        if (
          blob.type !== "image/webp"
        ) {
          throw new Error(
            "Браузер не поддерживает " +
            "кодирование WebP. " +
            "Выберите оригинал.",
          );
        }

        if (blob.size <= maxOutputBytes) {
          return makeResult(
            blob,
            width,
            height,
            file.size,
            true,
          );
        }

        maxSide = Math.max(
          480,
          Math.floor(maxSide * 0.8),
        );

        quality = Math.max(
          0.58,
          quality - 0.05,
        );
      }

      throw new Error(
        "Не удалось уменьшить изображение " +
        "до допустимого размера.",
      );
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  } finally {
    bitmap.close();
  }
}

export function blobToDataUrl(
  blob: Blob,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(
          new Error("Ошибка чтения изображения."),
        );
        return;
      }

      resolve(reader.result);
    };

    reader.onerror = () => {
      reject(
        reader.error ??
          new Error("Ошибка чтения файла."),
      );
    };

    reader.readAsDataURL(blob);
  });
}
