// Те же правила, что у react-markdown: он нужен только редактору,
// и этот файл не должен тянуть его в стартовую загрузку.
export function safeUrl(value: string): string {
  const colon = value.indexOf(":")
  const before = [value.indexOf("?"), value.indexOf("#"), value.indexOf("/")]
  if (colon === -1 || before.some(at => at !== -1 && colon > at) ||
      /^(https?|ircs?|mailto|xmpp)$/i.test(value.slice(0, colon))) {
    return value
  }
  return ""
}

// Картинка внутри текста заметки: ![имя](muninn-img:<id вложения>).
// Само изображение лежит в note.images (зашифрованный объект),
// в тексте — только ссылка на него. Удаление картинки из галереи
// оставляет в тексте пометку «изображение удалено».

export const IMG_PREFIX = "muninn-img:"

const MARKER = /!\[([^\]]*)\]\(muninn-img:([0-9a-f-]{36})\)/gi

export function imageMarkdown(image: { id: string; name: string }): string {
  const alt = image.name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[\[\]()\n]/g, " ")
    .trim()
  return `![${alt}](${IMG_PREFIX}${image.id})`
}

export function inlineImageIds(body: string): string[] {
  return [...body.matchAll(MARKER)].map(m => m[2].toLowerCase())
}

export function imageIdFromSrc(src: string | undefined): string | null {
  if (!src || !src.startsWith(IMG_PREFIX)) return null
  const id = src.slice(IMG_PREFIX.length).toLowerCase()
  return /^[0-9a-f-]{36}$/.test(id) ? id : null
}

// Экспорт в Obsidian: маркеры превращаются в ![[Attachments/…]],
// а картинки, уже вставленные в текст, повторно не дописываются.
export function markersToObsidian(
  body: string,
  fileNameFor: (id: string) => string | null
): { body: string; used: Set<string> } {
  const used = new Set<string>()
  const out = body.replace(MARKER, (whole, _alt, id: string) => {
    const name = fileNameFor(id.toLowerCase())
    if (!name) return whole
    used.add(id.toLowerCase())
    return `![[Attachments/${name}]]`
  })
  return { body: out, used }
}

// react-markdown вырезает адреса с неизвестными схемами. Наши
// внутренние схемы пропускаем: они никуда не ведут, кроме самого
// приложения, остальное проходит штатную проверку.
export function muninnUrlTransform(url: string): string {
  if (url.startsWith(IMG_PREFIX) || url.startsWith("muninn-wiki:")) {
    return url
  }
  return safeUrl(url)
}
