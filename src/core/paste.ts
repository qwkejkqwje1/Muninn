// Вставка и перетаскивание картинок на уровне страницы.
//
// Принцип: тот, кто принял событие первым (CodeMirror, блок редактора),
// вызывает preventDefault, и страничный обработчик его пропускает.
// Так одна картинка не добавится дважды, а если никто не принял,
// сработает общий обработчик и Ctrl+V работает без клика в поле.

export function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter(file => file.type.startsWith("image/"))
}

export function splitFiles(files: File[]): {
  images: File[]
  rest: File[]
} {
  return {
    images: files.filter(file => file.type.startsWith("image/")),
    rest: files.filter(file => !file.type.startsWith("image/"))
  }
}

// Куда девать брошенные в открытый редактор файлы: не-картинки —
// во вложения, картинки в тексте — в позицию бросания (это делает
// сам текстовый редактор), картинки вне текста — в позицию курсора.
export function editorDropRoute(files: File[], inText: boolean): {
  images: File[]
  rest: File[]
  imagesAt: "drop-position" | "cursor" | "none"
} {
  const { images, rest } = splitFiles(files)
  return {
    images,
    rest,
    imagesAt: !images.length
      ? "none"
      : inText ? "drop-position" : "cursor"
  }
}

// onFiles возвращает false, если не берёт события на себя (например,
// открыта заметка и картинку примет редактор): тогда событие остаётся
// для следующего обработчика. Любое другое значение — принято.
export function installImagePaste(
  onFiles: (files: File[]) => boolean | void,
  target: Document = document
): () => void {
  const onPaste = (event: ClipboardEvent) => {
    if (event.defaultPrevented) return
    const files = imageFiles(event.clipboardData?.files)
    if (!files.length) return
    if (onFiles(files) === false) return
    event.preventDefault()
  }

  // Без preventDefault на dragover браузер откроет файл вместо drop.
  const onDragOver = (event: DragEvent) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  }

  const onDrop = (event: DragEvent) => {
    if (event.defaultPrevented) return
    // Внутренний drag (карточка/папка Muninn): браузер заодно кладёт
    // картинку карточки в Files, но это перенос заметки, а не новая
    // заметка из файла.
    const types = event.dataTransfer?.types ?? []
    if (types.some(t => t.startsWith("application/x-muninn-"))) return
    const all = [...(event.dataTransfer?.files ?? [])]
    const files = imageFiles(event.dataTransfer?.files)
    if (!files.length) return
    // Смешанный набор (картинка+PDF) не забираем: иначе событие
    // поглотится здесь и не-картинки молча пропадут. Весь набор
    // примет installFileDrop и разложит по видам файлов сам.
    if (files.length !== all.length) return
    if (onFiles(files) === false) return
    event.preventDefault()
  }

  target.addEventListener("paste", onPaste)
  target.addEventListener("dragover", onDragOver)
  target.addEventListener("drop", onDrop)

  return () => {
    target.removeEventListener("paste", onPaste)
    target.removeEventListener("dragover", onDragOver)
    target.removeEventListener("drop", onDrop)
  }
}

// 1.0.20: перетаскивание НЕ-картинок в любом месте страницы.
// Раньше файл можно было бросить только в открытый редактор,
// а на главном списке браузер просто открывал файл / ничего не
// происходило. onFiles=false — не берём (открыта заметка, там
// примет редактор).
export function installFileDrop(
  onFiles: (files: File[]) => boolean | void,
  target: Document = document
): () => void {
  const onDragOver = (event: DragEvent) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault()
  }
  const onDrop = (event: DragEvent) => {
    if (event.defaultPrevented) return
    const types = event.dataTransfer?.types ?? []
    if (types.some(t => t.startsWith("application/x-muninn-"))) return
    // 1.0.23: один общий обработчик всех файлов: смешанный
    // набор картинка+PDF не теряет файлы.
    const files = [...(event.dataTransfer?.files ?? [])]
    if (!files.length) return
    if (onFiles(files) === false) return
    event.preventDefault()
  }
  target.addEventListener("dragover", onDragOver)
  target.addEventListener("drop", onDrop)
  return () => {
    target.removeEventListener("dragover", onDragOver)
    target.removeEventListener("drop", onDrop)
  }
}
