// Клиппер: букмарклет открывает Muninn, заголовок/выделение/адрес
// едут во фрагменте (#clip=…), который браузер на сервер не
// отправляет даже без service worker. Если Muninn уже открыт,
// новая вкладка передаёт вырезку ему через BroadcastChannel.
// Токенов в букмарклете нет. Модуль намеренно маленький: его
// импортирует main.tsx до ворот входа.

// --- Клиппер ---

export interface ClipParts {
  title: string
  text: string
  url: string
}

export const CLIP_CHANNEL = "muninn-clip"

// Разбор фрагмента клиппера #clip=1&title=…&text=…&url=….
// Фрагмент браузер на сервер не отправляет.
export function parseClipHash(hash: string): ClipParts | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""))
  if (params.get("clip") !== "1") return null
  const parts = {
    title: (params.get("title") ?? "").slice(0, 300),
    text: (params.get("text") ?? "").slice(0, 8000),
    url: (params.get("url") ?? "").slice(0, 2000)
  }
  return parts.title || parts.text || parts.url ? parts : null
}

// Букмарклет без токенов: выделение, заголовок и адрес страницы
// кладутся во фрагмент ссылки, а не в query — открытый текст не
// уходит на сервер даже в браузере без service worker Muninn.
export function clipperBookmarklet(origin: string): string {
  const code =
    "(()=>{const s=String(getSelection()||'').slice(0,8000);" +
    "const p=new URLSearchParams({clip:'1'," +
    "title:document.title.slice(0,300),url:location.href});" +
    "if(s)p.set('text',s);" +
    "open(" + JSON.stringify(origin + "/") + "+'#'+p.toString()," +
    "'_blank','noopener')})()"
  return "javascript:" + encodeURIComponent(code)
}

// Вырезка дописывается в конец быстрого ввода: набранный, но ещё
// не сохранённый текст владельца клиппер не затирает.
export function appendClipText(current: string, clip: string): string {
  if (!clip.trim()) return current
  if (!current.trim()) return clip
  return current.replace(/\s+$/, "") + "\n" + clip
}
