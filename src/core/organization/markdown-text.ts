// Текст markdown, в котором бывают хештеги: без кода, HTML, ссылок,
// картинок и определений. Каждый вырезанный кусок заменяется
// переводом строки — для хештега это такое же начало текста, как
// граница узла у настоящего парсера.

const QUOTE = /^ {0,3}> ?/
const LIST = /^( {0,12})([-*+]|\d{1,9}[.)])([ \t]+|$)/
const FENCE = /^ *(`{3,}(?=[^`]*$)|~{3,})/
const DEFINITION = /^ {0,3}\[((?:\\.|[^\]\\^])+)\]:\s*\S/
const TABLE_RULE = /^ *\|?(?: *:?-+:? *\|)+ *(?::?-+:? *)?$/
const HTML_BLOCK = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$)/i
const RAW_BLOCK = /^ {0,3}<(script|pre|style|textarea)(?:[\s>]|$)/i
const TAG = /<(?:\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|!--[\s\S]*?-->|![A-Za-z][^>]*>|\?[\s\S]*?\?>|[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>|[^\s@<>]+@[^\s@<>]+>)/y
const LONE_TAG = new RegExp("^ {0,3}" + TAG.source + "\\s*$")
const ENTITY = /&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|(num|quot|apos|nbsp|laquo|lpar|lsqb|lbrace|Tab|NewLine));/y
const NAMED: Record<string, string> = {
  num: "#", quot: "\"", apos: "'", nbsp: " ", laquo: "«", lpar: "(",
  lsqb: "[", lbrace: "{", Tab: "\t", NewLine: "\n"
}
const URL_START = /(?:https?:\/\/|www\.)[^\s<]/iy

const label = (text: string) =>
  text.trim().replace(/\s+/g, " ").toLowerCase()

/** Разбор по строкам: выкидывает кодовые и HTML-блоки. */
function blocks(markdown: string) {
  const lines = markdown.split(/\r\n?|\n/)
  const chunks: string[] = []
  const defined = new Set<string>()
  let chunk: string[] = []
  let fence = ""
  let fenceDepth = 0
  let htmlEnd: RegExp | null = null
  let listIndent = 0
  let blank = true
  let table = false
  const flush = () => {
    if (chunk.length) chunks.push(chunk.join("\n"))
    chunk = []
  }
  let depth = 0
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^\t+/, tabs => "    ".repeat(tabs.length))
    let quotes = 0
    while (QUOTE.test(line)) {
      line = line.replace(QUOTE, "")
      quotes++
    }
    if (fence) {
      if (quotes >= fenceDepth) {
        const close = /^ *(`{3,}|~{3,}) *$/.exec(line)
        if (close && close[1][0] === fence[0] &&
            close[1].length >= fence.length) fence = ""
        continue
      }
      fence = ""
    }
    if (htmlEnd) {
      if (htmlEnd.test(line)) {
        if (htmlEnd.source === "^\\s*$") blank = true
        htmlEnd = null
      }
      continue
    }
    if (!line.trim()) {
      flush()
      blank = true
      table = false
      continue
    }
    if (quotes !== depth && (quotes > depth || blank)) {
      flush()
      listIndent = 0
    }
    depth = quotes

    let marker = LIST.exec(line)
    const indent = /^ */.exec(line)![0].length
    // Четыре пробела после пустой строки — это код, а не пункт списка.
    if (indent >= listIndent + 4 && (blank || !chunk.length)) {
      flush()
      continue
    }
    if (marker) {
      flush()
      listIndent = 0
      while (marker) {
        listIndent += marker[0].length
        line = line.slice(marker[0].length)
        marker = LIST.exec(line)
      }
      line = line.replace(/^\[[ xX]\][ \t]+/, "")
    } else if (indent < listIndent &&
               (blank || /^ {0,3}(#{1,6}\s|<|```|~~~)/.test(line))) {
      // Заголовок, блок кода или HTML без отступа закрывают список.
      listIndent = 0
    }

    const open = FENCE.exec(line)
    if (open) {
      flush()
      fence = open[1]
      fenceDepth = quotes
      blank = false
      continue
    }
    const raw = RAW_BLOCK.exec(line)
    const end = raw
      ? new RegExp("</" + raw[1] + ">", "i")
      : /^ {0,3}<!--/.test(line)
        ? /-->/
        : HTML_BLOCK.test(line) || (!chunk.length && LONE_TAG.test(line))
          ? /^\s*$/
          : null
    if (end) {
      flush()
      // Блок вида «<!-- … -->» может закончиться в той же строке.
      if (end.source === "^\\s*$" || !end.test(line)) htmlEnd = end
      blank = false
      continue
    }
    const definition = !chunk.length && DEFINITION.exec(line)
    if (definition) {
      defined.add(label(definition[1]))
      blank = false
      continue
    }
    if (!table && line.includes("|") &&
        TABLE_RULE.test(lines[i + 1] ?? "")) {
      flush()
      table = true
    }
    const heading = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(line)
    if (heading) {
      flush()
      chunks.push(line.slice(heading[0].length))
    } else if (table) {
      for (const cell of line.split(/(?<!\\)\|/)) chunks.push(cell)
    } else {
      chunk.push(line)
    }
    blank = false
  }
  flush()
  return { chunks, defined }
}

/** Конец скобочной пары с учётом вложенности и экранирования. */
function closing(text: string, from: number, open: string, close: string) {
  let depth = 0
  for (let i = from; i < text.length && i - from < 2000; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i
  }
  return -1
}

/** Строчная разметка одного абзаца. */
function inline(text: string, defined: Set<string>): string {
  const out: string[] = []
  // Открытые *, _, ~: становятся границей, только если нашлась пара.
  const openers: { mark: string; at: number }[] = []
  let i = 0
  const at = (pattern: RegExp) => {
    pattern.lastIndex = i
    return pattern.exec(text)
  }
  while (i < text.length) {
    const c = text[i]
    if (c === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "")) {
      out.push(text[i + 1])
      i += 2
    } else if (c === "`") {
      let n = 1
      while (text[i + n] === "`") n++
      const run = /`+/g
      run.lastIndex = i + n
      let end = run.exec(text)
      while (end && end[0].length !== n) end = run.exec(text)
      out.push(end ? "\n" : "`".repeat(n))
      i = end ? end.index + n : i + n
    } else if (c === "<" && at(TAG)) {
      i = TAG.lastIndex
      out.push("\n")
    } else if (c === "&" && at(ENTITY)) {
      const [, dec, hex, name] = at(ENTITY)!
      const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : 0
      out.push(name ? NAMED[name]
        : code <= 0x10ffff ? String.fromCodePoint(code) : "")
      i = ENTITY.lastIndex
    } else if (c === "[" || (c === "!" && text[i + 1] === "[")) {
      const start = c === "!" ? i + 1 : i
      const end = closing(text, start, "[", "]")
      let next = -1
      if (end > 0 && text[end + 1] === "(") {
        const paren = closing(text, end + 1, "(", ")")
        const inside = text.slice(end + 2, paren).trim()
        if (paren > 0 &&
            /^(?:<[^<>\n]*>|[^\s<>]*)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?$/
              .test(inside)) next = paren + 1
      }
      if (next < 0 && end > 0) {
        const ref = text[end + 1] === "["
          ? text.indexOf("]", end + 2) : -1
        const name = ref > end + 2
          ? text.slice(end + 2, ref) : text.slice(start + 1, end)
        if (defined.has(label(name))) next = ref > 0 ? ref + 1 : end + 1
      }
      if (next > 0) {
        out.push("\n")
        i = next
      } else {
        out.push(text.slice(i, start + 1))
        i = start + 1
      }
    } else if ((c === "h" || c === "H" || c === "w" || c === "W") &&
               !/[A-Za-z]/.test(text[i - 1] ?? "") && at(URL_START)) {
      while (i < text.length && !/[\s<]/.test(text[i])) i++
      out.push("\n")
    } else if (c === "*" || c === "_" || c === "~") {
      let n = 1
      while (text[i + n] === c) n++
      const before = text[i - 1] ?? " "
      const after = text[i + n] ?? " "
      const word = /[\p{L}\p{N}]/u
      const canClose = !/\s/.test(before) && !(c === "_" && word.test(after))
      const canOpen = !/\s/.test(after) && !(c === "_" && word.test(before))
      let pair = -1
      if (canClose) {
        for (let k = openers.length - 1; k >= 0; k--) {
          if (openers[k].mark[0] === c) { pair = k; break }
        }
      }
      if (pair >= 0) {
        out[openers[pair].at] = "\n"
        out.push("\n")
        openers.length = pair
      } else {
        if (canOpen) openers.push({ mark: c.repeat(n), at: out.length })
        out.push(c.repeat(n))
      }
      i += n
    } else {
      out.push(c)
      i++
    }
  }
  return out.join("")
}

export function visibleText(markdown: string): string {
  const { chunks, defined } = blocks(markdown)
  return chunks.map(chunk => inline(chunk, defined)).join("\n")
}
