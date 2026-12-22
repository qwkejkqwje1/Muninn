/**
 * Линкификация текста превью карточки: разбивает строку на текстовые
 * сегменты и ссылки, чтобы рендер мог показать кликабельные <a>,
 * не теряя href при обрезке подписи.
 *
 * Кликабельными становятся:
 * - markdown-ссылки [подпись](https://…) и [подпись](domain.ru/path);
 * - голые URL со схемой https://… / http://…;
 * - www.domain.com/…;
 * - голые домены с известным TLD: domain.ru, sub.example.com/path.
 *
 * Намеренно НЕ становятся ссылками: имена файлов (notes.md, archive.zip,
 * script.js — их «расширения» не входят в список TLD либо отсекаются),
 * версии и даты (1.2.3, 22.12.2026), e-mail (домен после @ не трогаем),
 * относительные пути и wiki-ссылки [[…]] (их обрабатывает очистка превью).
 */

export interface TextSegment {
  type: "text"
  text: string
}

export interface LinkSegment {
  type: "link"
  /** Видимая подпись: текст markdown-ссылки или сам URL как написан. */
  text: string
  href: string
  /** true — голый URL/домен (подпись можно сокращать при рендере). */
  bare: boolean
}

export type PreviewSegment = TextSegment | LinkSegment

// Известные TLD для голых доменов без схемы. Расширения файлов сюда не
// входят (md, zip, js, png, json…), поэтому имена файлов не линкифицируются.
const TLDS = new Set([
  "ru", "su", "рф", "by", "бел", "kz", "қаз", "ua", "укр", "uz", "kg",
  "tj", "am", "az", "ge", "com", "net", "org", "info", "biz",
  "name", "pro", "mobi", "io", "dev", "app", "ai", "me", "co", "cc",
  "ws", "tv", "fm", "gg", "xyz", "top", "site", "online", "store",
  "tech", "club", "link", "live", "world", "today", "life", "space",
  "website", "fun", "icu", "buzz", "work", "zone", "agency", "digital",
  "eu", "de", "uk", "fr", "it", "es", "nl", "be", "pl", "cz", "sk",
  "se", "no", "fi", "dk", "at", "ch", "pt", "gr", "hu", "ro", "bg",
  "hr", "rs", "lt", "lv", "ee", "ie", "is", "lu", "mt", "cy",
  "us", "ca", "mx", "br", "ar", "cl", "pe", "au", "nz", "jp", "cn",
  "kr", "in", "id", "th", "vn", "ph", "my", "sg", "hk", "tw", "tr",
  "il", "ae", "sa", "eg", "za", "ng", "ke", "gov", "edu", "mil", "int",
  "xn--p1ai"
])

const LABEL = String.raw`[\p{L}0-9](?:[\p{L}0-9-]*[\p{L}0-9])?`
const DOMAIN = String.raw`(?:${LABEL}\.)+[\p{L}]{2,}`
const PATH = String.raw`(?:[/?#][^\s<>"']*)?`

const LINK_RE = new RegExp(
  [
    // markdown-ссылка [подпись](адрес) — адрес проверяем отдельно
    String.raw`\[(?<mdLabel>[^\]\n]+)\]\(\s*(?<mdHref>[^\s)]+)(?:\s+"[^"]*")?\s*\)`,
    // URL со схемой
    String.raw`(?<scheme>https?:\/\/[^\s<>"']+)`,
    // www.…
    String.raw`(?<www>www\.${DOMAIN}(?::\d+)?${PATH})`,
    // голый домен, TLD проверяем по списку
    String.raw`(?<bare>${DOMAIN}(?::\d+)?${PATH})`
  ].join("|"),
  "giu"
)

function domainTld(host: string): string {
  const clean = host.split(/[:/?#]/)[0].replace(/\.+$/, "")
  const parts = clean.split(".")
  return (parts[parts.length - 1] ?? "").toLowerCase()
}

/** Можно ли считать адрес внешней ссылкой и какой у него href. */
export function linkHref(raw: string): string | null {
  const value = raw.trim()
  if (/^https?:\/\/\S+$/i.test(value)) return value
  if (/^www\./i.test(value)) {
    return TLDS.has(domainTld(value.slice(4))) ? "https://" + value : null
  }
  if (new RegExp(String.raw`^${DOMAIN}(?::\d+)?${PATH}$`, "iu").test(value)) {
    return TLDS.has(domainTld(value)) ? "https://" + value : null
  }
  return null
}

/** Отрезать хвостовую пунктуацию, не входящую в URL. */
function trimUrlTail(url: string): string {
  let out = url
  for (;;) {
    const before = out
    out = out.replace(/[.,;:!?…»”’*~`]+$/u, "")
    // Закрывающие скобки — только если они не парные внутри URL
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]] as const) {
      while (
        out.endsWith(close) &&
        out.split(close).length > out.split(open).length
      ) {
        out = out.slice(0, -1)
      }
    }
    if (out === before) return out
  }
}

const BAD_BEFORE = /[\p{L}0-9@._~/-]/u

export function linkifyText(text: string): PreviewSegment[] {
  const segments: PreviewSegment[] = []
  let last = 0
  LINK_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LINK_RE.exec(text)) !== null) {
    const groups = match.groups ?? {}
    const start = match.index
    const before = start > 0 ? text[start - 1] : ""

    let segment: LinkSegment | null = null
    let consumed = match[0].length

    if (groups.mdLabel !== undefined) {
      // Не трогаем картинки ![alt](…) и wiki [[…]] — их чистит превью
      if (before === "!" || before === "[") continue
      const href = linkHref(groups.mdHref)
      if (!href) continue
      segment = { type: "link", text: groups.mdLabel, href, bare: false }
    } else {
      // Домен внутри e-mail, пути или слова не линкифицируем
      if (before && BAD_BEFORE.test(before)) continue
      const raw = groups.scheme ?? groups.www ?? groups.bare
      const trimmed = trimUrlTail(raw)
      if (!trimmed) continue
      const href = linkHref(trimmed)
      if (!href) continue
      segment = { type: "link", text: trimmed, href, bare: true }
      consumed = trimmed.length
    }

    if (start > last) {
      segments.push({ type: "text", text: text.slice(last, start) })
    }
    segments.push(segment)
    last = start + consumed
    LINK_RE.lastIndex = last
  }
  if (last < text.length) {
    segments.push({ type: "text", text: text.slice(last) })
  }
  if (!segments.length && text) segments.push({ type: "text", text })
  return segments
}

/**
 * Обрезать сегменты по видимой длине. href ссылки сохраняется целиком,
 * даже если подпись обрезана.
 */
export function truncateSegments(
  segments: PreviewSegment[],
  maxLength: number
): PreviewSegment[] {
  const total = segments.reduce((sum, s) => sum + s.text.length, 0)
  if (total <= maxLength) return segments
  const out: PreviewSegment[] = []
  let left = maxLength
  for (const segment of segments) {
    if (left <= 0) break
    if (segment.text.length <= left) {
      out.push(segment)
      left -= segment.text.length
    } else {
      const cut = segment.text.slice(0, left).trimEnd()
      if (cut) out.push({ ...segment, text: cut })
      left = 0
    }
  }
  out.push({ type: "text", text: "…" })
  return out
}
