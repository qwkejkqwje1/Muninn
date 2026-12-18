export async function openInkImage(
  blob: Blob,
): Promise<ImageBitmap> {
  const supported = [
    "image/jpeg",
    "image/png",
    "image/webp",
  ];

  if (!supported.includes(blob.type)) {
    throw new Error(
      "Неподдерживаемый формат изображения.",
    );
  }

  if (blob.size > 25 * 1024 * 1024) {
    throw new Error(
      "Изображение слишком большое.",
    );
  }

  const bitmap = await createImageBitmap(
    blob,
    {
      imageOrientation: "from-image",
    },
  );

  if (
    bitmap.width * bitmap.height >
    40000000
  ) {
    bitmap.close();

    throw new Error(
      "Слишком большое разрешение изображения.",
    );
  }

  return bitmap;
}
