// Превью ссылки: заголовок и картинка страницы. Браузер чужие сайты
// читать не может, поэтому страницу скачивает worker. Адрес и ответ
// нигде не сохраняются и не пишутся в журнал.

const PAGE_LIMIT = 400_000
const IMAGE_LIMIT = 1_500_000
const TIMEOUT_MS = 7000
const AGENT = "Mozilla/5.0 (compatible; MuninnLinkPreview/1.0)"

// Только обычные публичные адреса: без логина, порта и IP.
export function publicUrl(raw) {
  let url
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username || url.password || url.port) return null
  const host = url.hostname.toLowerCase().replace(/\.$/, "")
  if (!host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host))
    return null
  // IP, спрятанный в поддомене (127.0.0.1.nip.io и подобные).
  if (/(^|\.)\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(\.|$)/.test(host))
    return null
  if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host))
    return null
  return url
}

// Переадресации проверяются так же, как первый адрес.
async function get(start, accept, signal, fetcher) {
  let url = start
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetcher(url.href, {
      redirect: "manual",
      signal,
      headers: { "User-Agent": AGENT, Accept: accept,
        "Accept-Language": "ru,en;q=0.8" }
    })
    if (response.status < 300 || response.status >= 400) {
      return response.ok ? { response, url } : null
    }
    const next = response.headers.get("Location")
    url = next ? publicUrl(new URL(next, url).href) : null
    if (!url) return null
  }
  return null
}

async function readUpTo(response, limit) {
  if (!response.body) return { bytes: new Uint8Array(0), whole: true }
  const reader = response.body.getReader()
  const parts = []
  let size = 0
  let whole = true
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    if (size > limit) {
      whole = false
      await reader.cancel()
      break
    }
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  return { bytes, whole }
}

function decodeHtml(bytes, type) {
  const head = new TextDecoder().decode(bytes.subarray(0, 4096))
  const charset =
    /charset=["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? "utf-8"
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

const NAMED = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'",
  nbsp: " ", mdash: "—", ndash: "–", laquo: "«", raquo: "»" }

const unescape = text => text.replace(
  /&(#x[\da-f]+|#\d+|\w+);/gi, (all, code) => {
    if (code[0] !== "#") return NAMED[code.toLowerCase()] ?? all
    const n = code[1] === "x" || code[1] === "X"
      ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return n <= 0x10ffff ? String.fromCodePoint(n) : all
  })

export function parsePage(html) {
  const meta = new Map()
  for (const [tag] of html.matchAll(/<meta\s[^>]*>/gi)) {
    const attrs = {}
    for (const [, name, a, b] of tag.matchAll(
      /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[name.toLowerCase()] = a ?? b
    }
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase()
    if (key && attrs.content && !meta.has(key)) meta.set(key, attrs.content)
  }
  const title = meta.get("og:title") ?? meta.get("twitter:title") ??
    /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ""
  return {
    title: unescape(title).replace(/\s+/g, " ").trim().slice(0, 200),
    image: unescape(meta.get("og:image") ?? meta.get("twitter:image") ?? "")
  }
}

function toBase64(bytes) {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export async function linkPreview(raw, fetcher = fetch) {
  const start = publicUrl(raw)
  if (!start) return null
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  try {
    const page = await get(start, "text/html", signal, fetcher)
    const type = page?.response.headers.get("Content-Type") ?? ""
    if (!page || !/text\/html|application\/xhtml/i.test(type)) return null
    const { bytes } = await readUpTo(page.response, PAGE_LIMIT)
    const { title, image } = parsePage(decodeHtml(bytes, type))
    if (!title) return null
    const preview = { title }

    // Картинка необязательна: без неё остаётся заголовок.
    try {
      const src = image && publicUrl(new URL(image, page.url).href)
      const picture = src && await get(src, "image/*", signal, fetcher)
      const mime = picture?.response.headers
        .get("Content-Type")?.split(";")[0].trim().toLowerCase()
      if (/^image\/(jpeg|png|webp|gif)$/.test(mime ?? "")) {
        const body = await readUpTo(picture.response, IMAGE_LIMIT)
        if (body.whole) {
          preview.image = toBase64(body.bytes)
          preview.imageType = mime
        }
      }
    } catch {
      // остаётся превью без картинки
    }
    return preview
  } catch {
    return null
  }
}
