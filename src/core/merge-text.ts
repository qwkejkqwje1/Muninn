// Построчное трёхстороннее слияние текста (волна A1, 0.6.51).
//
// Hunk-слияние в стиле diff3: каждая сторона сравнивается с общим
// предком построчным LCS, правки превращаются в hunks — диапазоны
// строк базы и их замены. Непересекающиеся диапазоны применяются
// обе, соседние строки не конфликтуют, вставка на границе чужого
// диапазона применяется вместе с ним. Пересечение диапазонов или
// слишком большой LCS — null: диалог конфликта, не угадывание.
//
// Строки сравниваются по ключу: без хвостовых пробелов и без
// маркера задачи в конце строки (живой формат —
// <!-- muninn-task:UUID -->, см. tasks.ts; короткий <!-- task:... -->
// из брифа тоже распознаётся). Обе стороны, пометившие одну строку
// разными id, не конфликтуют и не плодят дубли маркеров. В вывод
// идут сырые строки; выбор между сырыми вариантами одной строки
// канонический (маркер важнее его отсутствия, дальше — меньшая
// строка), а вставки в одну точку склеиваются в порядке по
// содержимому, поэтому mergeText(base, a, b) === mergeText(base, b, a)
// и устройства сходятся к одному результату независимо от того,
// чья версия локальная. CRLF/CR нормализуются в LF.

// Маркер задачи в конце строки: живой muninn-task:UUID и короткий
// task:... из брифа. Группа 1 — сам комментарий целиком.
const TASK_MARKER =
  /[ \t]*(<!--\s*(?:muninn-)?task:[^>]*?-->)[ \t]*$/i

export function lineKey(line: string): string {
  return line.replace(TASK_MARKER, "").replace(/[ \t]+$/, "")
}

function markerOf(line: string): string | undefined {
  return line.match(TASK_MARKER)?.[1]
}

// Канонический выбор сырой строки из двух вариантов с одним ключом:
// строка с маркером задачи побеждает строку без него (id задачи не
// теряется), дальше — лексикографически меньшая. Симметрично:
// canonicalLine(a, b) === canonicalLine(b, a).
function canonicalLine(a: string, b: string): string {
  if (a === b) return a
  const ma = markerOf(a)
  const mb = markerOf(b)
  if (Boolean(ma) !== Boolean(mb)) return ma ? a : b
  return a < b ? a : b
}

const normalize = (text: string) => text.replace(/\r\n?/g, "\n")

// Предел таблицы LCS (ячеек). Общие начало/конец отрезаются до
// таблицы, поэтому типичная правка большой заметки в предел
// укладывается; превышение — честный null, а не зависание.
const MAX_LCS_CELLS = 4_000_000

interface Hunk {
  // Диапазон строк базы [start, end); start === end — вставка.
  start: number
  end: number
  // Сырые строки замены (пусто — удаление диапазона).
  lines: string[]
}

interface SideDiff {
  hunks: Hunk[]
  // Сырые варианты неизменённых по ключу строк базы: только
  // хвостовые пробелы и/или маркер задачи. Индекс строки базы ->
  // сырая строка этой стороны.
  raw: Map<number, string>
}

// LCS-выравнивание базы со стороной по ключам строк. null —
// таблица больше предела.
function diffSide(base: string[], side: string[]): SideDiff | null {
  const baseKeys = base.map(lineKey)
  const sideKeys = side.map(lineKey)

  let head = 0
  while (
    head < base.length && head < side.length &&
    baseKeys[head] === sideKeys[head]
  ) head++
  let tail = 0
  while (
    tail < base.length - head && tail < side.length - head &&
    baseKeys[base.length - 1 - tail] ===
      sideKeys[side.length - 1 - tail]
  ) tail++

  const x = baseKeys.slice(head, base.length - tail)
  const y = sideKeys.slice(head, side.length - tail)
  if ((x.length + 1) * (y.length + 1) > MAX_LCS_CELLS) return null

  // table[i][j] — длина LCS x[i..] и y[j..], плоский массив.
  const width = y.length + 1
  const table = new Uint32Array((x.length + 1) * width)
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] = x[i] === y[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }

  const hunks: Hunk[] = []
  const raw = new Map<number, string>()
  const noteRaw = (baseIndex: number, sideIndex: number) => {
    if (base[baseIndex] !== side[sideIndex]) {
      raw.set(baseIndex, side[sideIndex])
    }
  }
  for (let k = 0; k < head; k++) noteRaw(k, k)
  for (let k = 0; k < tail; k++) {
    noteRaw(base.length - tail + k, side.length - tail + k)
  }

  let i = 0
  let j = 0
  let open: Hunk | undefined
  const close = () => {
    if (open) hunks.push(open)
    open = undefined
  }
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      close()
      noteRaw(head + i, head + j)
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      // Удаление строки базы. При равенстве предпочитаем удаление:
      // детерминированно и совпадает с diff.ts.
      open ??= { start: head + i, end: head + i, lines: [] }
      open.end = head + i + 1
      i++
    } else {
      open ??= { start: head + i, end: head + i, lines: [] }
      open.lines.push(side[head + j])
      j++
    }
  }
  while (i < x.length) {
    open ??= { start: head + i, end: head + i, lines: [] }
    open.end = head + i + 1
    i++
  }
  while (j < y.length) {
    open ??= { start: head + i, end: head + i, lines: [] }
    open.lines.push(side[head + j])
    j++
  }
  close()

  // Минимализация: края замены, совпадающие по ключу с краями
  // диапазона базы (дубли строк сбивают LCS), — не правка, а сырой
  // вариант той же строки. Соседние правки от этого не слипаются.
  const minimal: Hunk[] = []
  for (const hunk of hunks) {
    let { start, end } = hunk
    let lines = hunk.lines
    while (
      lines.length && start < end &&
      lineKey(lines[0]) === baseKeys[start]
    ) {
      if (lines[0] !== base[start]) raw.set(start, lines[0])
      start++
      lines = lines.slice(1)
    }
    while (
      lines.length && start < end &&
      lineKey(lines[lines.length - 1]) === baseKeys[end - 1]
    ) {
      const last = lines[lines.length - 1]
      if (last !== base[end - 1]) raw.set(end - 1, last)
      end--
      lines = lines.slice(0, -1)
    }
    if (start < end || lines.length) minimal.push({ start, end, lines })
  }

  return { hunks: minimal, raw }
}

const keysOf = (lines: string[]) => lines.map(lineKey)
const sameKeys = (a: string[], b: string[]) =>
  a.length === b.length && a.every((line, i) => lineKey(line) === lineKey(b[i]))

// Вставки обеих сторон в одну точку базы. Общий префикс/суффикс по
// ключам выводится один раз, остатки склеиваются в порядке по
// содержимому. Одна вставка — продолжение другой («hel»/«hello»,
// черновик посреди печати) — null: склейка продублировала бы или
// потеряла текст.
function combineInsertions(a: string[], b: string[]): string[] | null {
  let head = 0
  while (
    head < a.length && head < b.length &&
    lineKey(a[head]) === lineKey(b[head])
  ) head++
  let tail = 0
  while (
    tail < a.length - head && tail < b.length - head &&
    lineKey(a[a.length - 1 - tail]) === lineKey(b[b.length - 1 - tail])
  ) tail++

  const prefix = a.slice(0, head)
    .map((line, i) => canonicalLine(line, b[i]))
  const suffix = a.slice(a.length - tail)
    .map((line, i) => canonicalLine(line, b[b.length - tail + i]))
  const restA = a.slice(head, a.length - tail)
  const restB = b.slice(head, b.length - tail)

  if (!restA.length || !restB.length) {
    return [...prefix, ...restA, ...restB, ...suffix]
  }

  const joinedA = keysOf(restA).join("\n")
  const joinedB = keysOf(restB).join("\n")
  if (
    joinedA.startsWith(joinedB) || joinedB.startsWith(joinedA) ||
    joinedA.endsWith(joinedB) || joinedB.endsWith(joinedA)
  ) {
    return null
  }

  const ordered = joinedA < joinedB ? [restA, restB] : [restB, restA]
  return [...prefix, ...ordered[0], ...ordered[1], ...suffix]
}

// Замена одного hunk с учётом сырых правок другой стороны внутри
// его диапазона: маркер задачи, добавленный другой стороной на
// строку, которую эта сторона отредактировала, переносится на
// отредактированную строку (id задачи переживает слияние), если
// число строк диапазона и замены совпадает.
function hunkLines(hunk: Hunk, otherRaw: Map<number, string>): string[] {
  if (hunk.lines.length !== hunk.end - hunk.start) return hunk.lines
  return hunk.lines.map((line, offset) => {
    const other = otherRaw.get(hunk.start + offset)
    if (!other) return line
    if (lineKey(line) === lineKey(other)) return canonicalLine(line, other)
    const marker = markerOf(other)
    if (marker && !markerOf(line)) {
      return line.replace(/[ \t]+$/, "") + " " + marker
    }
    return line
  })
}

// Трёхстороннее слияние текста. null — конфликт: обе стороны
// изменили пересекающиеся строки базы по-разному, вставка одной
// стороны — продолжение вставки другой, либо LCS слишком велик.
export function mergeText(
  base: string, local: string, remote: string
): string | null {
  const baseText = normalize(base)
  const localText = normalize(local)
  const remoteText = normalize(remote)
  if (localText === remoteText) return localText
  if (localText === baseText) return remoteText
  if (remoteText === baseText) return localText

  // Пустой текст — ноль строк, а не одна пустая: иначе обе стороны,
  // написавшие текст в пустую заметку, «заменяли» бы одну строку и
  // получали конфликт вместо склейки вставок в одну точку.
  const splitLines = (text: string) => text === "" ? [] : text.split("\n")
  const baseLines = splitLines(baseText)
  const localDiff = diffSide(baseLines, splitLines(localText))
  const remoteDiff = diffSide(baseLines, splitLines(remoteText))
  if (!localDiff || !remoteDiff) return null

  // Попарная проверка hunks двух сторон. Списки отсортированы и
  // внутри стороны не пересекаются, поэтому внутренний цикл можно
  // обрывать по началу диапазона.
  type Pair =
    | { kind: "same-range"; local: Hunk; remote: Hunk }
    | { kind: "same-point"; local: Hunk; remote: Hunk }
  const pairs = new Map<Hunk, Pair>()
  for (const l of localDiff.hunks) {
    for (const r of remoteDiff.hunks) {
      if (r.start > l.end) break
      if (r.end < l.start) continue
      const lInsert = l.start === l.end
      const rInsert = r.start === r.end
      if (lInsert && rInsert) {
        if (l.start === r.start) {
          pairs.set(l, { kind: "same-point", local: l, remote: r })
          pairs.set(r, pairs.get(l)!)
        }
        continue
      }
      if (lInsert || rInsert) {
        // Вставка на границе чужого диапазона (в том числе
        // удаление, кончающееся там, где начинается вставка)
        // применяется вместе с ним; строго внутри — конфликт.
        const point = lInsert ? l.start : r.start
        const range = lInsert ? r : l
        if (point > range.start && point < range.end) return null
        continue
      }
      // Оба диапазона непусты и пересекаются или касаются краями.
      if (l.start === r.start && l.end === r.end) {
        if (!sameKeys(l.lines, r.lines)) return null
        pairs.set(l, { kind: "same-range", local: l, remote: r })
        pairs.set(r, pairs.get(l)!)
      } else if (Math.max(l.start, r.start) < Math.min(l.end, r.end)) {
        return null
      }
      // Касание краями (l.end === r.start) — соседние строки,
      // не конфликт.
    }
  }

  const out: string[] = []
  const emitBase = (from: number, to: number) => {
    for (let k = from; k < to; k++) {
      const l = localDiff.raw.get(k)
      const r = remoteDiff.raw.get(k)
      out.push(
        l && r ? canonicalLine(l, r) : l ?? r ?? baseLines[k])
    }
  }

  let pos = 0
  let li = 0
  let ri = 0
  const done = new Set<Hunk>()
  while (li < localDiff.hunks.length || ri < remoteDiff.hunks.length) {
    const l = localDiff.hunks[li]
    const r = remoteDiff.hunks[ri]
    const next = Math.min(l?.start ?? Infinity, r?.start ?? Infinity)
    emitBase(pos, next)
    pos = next

    const hereL = l && l.start === pos && !done.has(l) ? l : undefined
    const hereR = r && r.start === pos && !done.has(r) ? r : undefined

    if (hereL && hereR) {
      const pair = pairs.get(hereL)
      if (pair?.kind === "same-point") {
        const combined = combineInsertions(hereL.lines, hereR.lines)
        if (!combined) return null
        out.push(...combined)
      } else if (pair?.kind === "same-range") {
        out.push(...hereL.lines.map((line, i) =>
          canonicalLine(line, hereR.lines[i])))
        pos = hereL.end
      } else if (hereL.start === hereL.end) {
        // Вставка на границе начала чужого диапазона: сначала
        // вставка, затем замена диапазона.
        out.push(...hereL.lines)
        out.push(...hunkLines(hereR, localDiff.raw))
        pos = hereR.end
      } else {
        out.push(...hereR.lines)
        out.push(...hunkLines(hereL, remoteDiff.raw))
        pos = hereL.end
      }
      done.add(hereL)
      done.add(hereR)
      li++
      ri++
    } else if (hereL) {
      out.push(...hunkLines(hereL, remoteDiff.raw))
      pos = hereL.end
      done.add(hereL)
      li++
    } else if (hereR) {
      out.push(...hunkLines(hereR, localDiff.raw))
      pos = hereR.end
      done.add(hereR)
      ri++
    } else {
      // Hunk уже применён в паре на этой же позиции (вставка на
      // границе диапазона другой стороны обрабатывается выше
      // одним шагом, сюда попасть не должны).
      if (l && done.has(l)) li++
      else if (r && done.has(r)) ri++
      else return null
    }
  }
  emitBase(pos, baseLines.length)
  return out.join("\n")
}

// Минимальные куски правки для редактора (волна A3): применение
// изменений к before в порядке следования даёт ровно after.
// Координаты — смещения в before, куски не пересекаются и идут по
// возрастанию; пустой массив — тексты равны. Нормализация CRLF
// здесь НЕ делается: документ редактора правится как есть.
export interface TextChange {
  from: number
  to: number
  insert: string
}

export function textChanges(before: string, after: string): TextChange[] {
  if (before === after) return []

  // Строки с терминаторами и их смещения в исходном тексте.
  const splitKeep = (text: string) => {
    const lines: string[] = []
    let start = 0
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") {
        lines.push(text.slice(start, i + 1))
        start = i + 1
      }
    }
    lines.push(text.slice(start))
    return lines
  }
  const a = splitKeep(before)
  const b = splitKeep(after)
  const offsets = (lines: string[]) => {
    const result = [0]
    for (const line of lines) result.push(result[result.length - 1] + line.length)
    return result
  }
  const aOff = offsets(a)

  const refine = (from: number, to: number, insert: string): TextChange[] => {
    const replaced = before.slice(from, to)
    let head = 0
    while (
      head < replaced.length && head < insert.length &&
      replaced[head] === insert[head]
    ) head++
    let tail = 0
    while (
      tail < replaced.length - head && tail < insert.length - head &&
      replaced[replaced.length - 1 - tail] ===
        insert[insert.length - 1 - tail]
    ) tail++
    const change: TextChange = {
      from: from + head,
      to: to - tail,
      insert: insert.slice(head, insert.length - tail)
    }
    return change.from === change.to && !change.insert ? [] : [change]
  }

  // Слишком много строк для LCS: один кусок по общему
  // префиксу/суффиксу — всё ещё точно, просто грубее.
  if ((a.length + 1) * (b.length + 1) > MAX_LCS_CELLS) {
    return refine(0, before.length, after)
  }

  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (
    tail < a.length - head && tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)

  const width = y.length + 1
  const table = new Uint32Array((x.length + 1) * width)
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i * width + j] = x[i] === y[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }

  const changes: TextChange[] = []
  let i = 0
  let j = 0
  let openFrom: number | undefined
  let openInsert = ""
  const close = (baseIndex: number) => {
    if (openFrom === undefined) return
    changes.push(...refine(openFrom, aOff[baseIndex], openInsert))
    openFrom = undefined
    openInsert = ""
  }
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      close(head + i)
      i++
      j++
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      openFrom ??= aOff[head + i]
      i++
    } else {
      openFrom ??= aOff[head + i]
      openInsert += y[j]
      j++
    }
  }
  while (i < x.length) {
    openFrom ??= aOff[head + i]
    i++
  }
  while (j < y.length) {
    openFrom ??= aOff[head + i]
    openInsert += y[j]
    j++
  }
  close(head + i)
  return changes
}
