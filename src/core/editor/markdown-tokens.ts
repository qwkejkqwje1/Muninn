// Чистые функции построчной разметки для live preview редактора:
// заголовки, чекбоксы задач, инлайн-токены. Без DOM и CodeMirror,
// поэтому покрываются обычными тестами.

export interface HeadingMatch {
  level: number
  text: string
  // Длина префикса «## » в символах.
  prefix: number
}

export function headingOf(line: string): HeadingMatch | null {
  const match = /^(#{1,6})\s+(.+)$/.exec(line)
  if (!match) return null
  return {
    level: match[1].length,
    text: match[2],
    prefix: match[0].length - match[2].length
  }
}

export interface TaskLineMatch {
  checked: boolean
  // Смещение символа состояния внутри строки.
  stateOffset: number
  // Длина префикса «- [ ] » целиком.
  prefix: number
}

export function taskLineOf(line: string): TaskLineMatch | null {
  const match = /^(\s*[-*+] \[)([ xX])\] /.exec(line)
  if (!match) return null
  return {
    checked: match[2] !== " ",
    stateOffset: match[1].length,
    prefix: match[0].length
  }
}

// Переключает чекбокс, остальная строка — включая маркер
// <!-- muninn-task:UUID --> в конце — не меняется.
export function toggleTaskLine(line: string): string {
  return line.replace(
    /^(\s*[-*+] \[)([ xX])(?=\] )/,
    (_, prefix: string, state: string) =>
      prefix + (state === " " ? "x" : " ")
  )
}

export type TokenKind =
  | "bold"
  | "italic"
  | "strike"
  | "highlight"
  | "code"
  | "url"

export interface InlineToken {
  from: number
  to: number
  kind: TokenKind
  // Длина открывающего и закрывающего маркера (0 у ссылок:
  // приглушать там нечего, текст ссылки виден целиком).
  marker: number
}

const TOKEN_PATTERN =
  /\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==|\*[^*\n]+\*|`[^`\n]+`|(?<!\[)\[[^\[\]\n]+\]\(https?:\/\/[^)\n]+\)/g

export function inlineTokens(line: string): InlineToken[] {
  const tokens: InlineToken[] = []

  for (const match of line.matchAll(TOKEN_PATTERN)) {
    const text = match[0]
    const from = match.index ?? 0
    const kind: TokenKind = text.startsWith("**")
      ? "bold"
      : text.startsWith("~~")
        ? "strike"
        : text.startsWith("==")
          ? "highlight"
          : text.startsWith("*")
            ? "italic"
            : text.startsWith("`")
              ? "code"
              : "url"
    const marker =
      kind === "bold" || kind === "strike" || kind === "highlight"
        ? 2
        : kind === "italic" || kind === "code"
          ? 1
          : 0
    tokens.push({ from, to: from + text.length, kind, marker })
  }

  return tokens
}

export interface OutlineItem {
  level: number
  text: string
  // Смещение начала строки заголовка в тексте заметки.
  offset: number
}

// Заголовки заметки для outline-панели; заголовки внутри fenced
// блоков кода не считаются.
export function outlineOf(body: string): OutlineItem[] {
  const items: OutlineItem[] = []
  let offset = 0
  let fenced = false

  for (const line of body.split("\n")) {
    if (/^```/.test(line)) {
      fenced = !fenced
    } else if (!fenced) {
      const heading = headingOf(line)
      if (heading) {
        items.push({
          level: heading.level,
          text: heading.text.trim(),
          offset
        })
      }
    }
    offset += line.length + 1
  }

  return items
}
