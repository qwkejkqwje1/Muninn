import { describe, expect, it } from "vitest"

import { mergeText, textChanges, type TextChange } from "./merge-text"

const apply = (before: string, changes: TextChange[]) => {
  let result = ""
  let pos = 0
  for (const change of changes) {
    result += before.slice(pos, change.from) + change.insert
    pos = change.to
  }
  return result + before.slice(pos)
}

// Детерминированный ГПСЧ: fuzz воспроизводим по seed.
function rng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

describe("mergeText: построчное слияние", () => {
  it("правки разных абзацев сходятся", () => {
    const base = "первый\n\nвторой\n\nтретий"
    const local = "первый правка\n\nвторой\n\nтретий"
    const remote = "первый\n\nвторой\n\nтретий правка"
    expect(mergeText(base, local, remote))
      .toBe("первый правка\n\nвторой\n\nтретий правка")
  })

  it("соседние строки не конфликтуют", () => {
    expect(mergeText("а\nб\nв", "А\nб\nв", "а\nБ\nв")).toBe("А\nБ\nв")
  })

  it("одна строка с двух сторон — конфликт", () => {
    expect(mergeText("а\nб\nв", "а\nмоя\nв", "а\nчужая\nв")).toBeNull()
  })

  it("вставка в начало + правка в конце сходятся", () => {
    const base = "середина\nконец"
    expect(mergeText(base, "начало\nсередина\nконец", "середина\nКОНЕЦ"))
      .toBe("начало\nсередина\nКОНЕЦ")
  })

  it("картинки muninn-img не теряются и не дублируются", () => {
    const img1 = "![фото](muninn-img:11111111-1111-4111-8111-111111111111)"
    const img2 = "![фото](muninn-img:22222222-2222-4222-8222-222222222222)"
    const base = "текст\n" + img1 + "\nхвост"
    const local = "текст\n" + img1 + "\n" + img2 + "\nхвост"
    const remote = "текст правка\n" + img1 + "\nхвост"
    const merged = mergeText(base, local, remote)!
    expect(merged).toBe("текст правка\n" + img1 + "\n" + img2 + "\nхвост")
    expect(merged.match(/muninn-img:/g)).toHaveLength(2)
    // Обе стороны вставили одну и ту же картинку в одну точку.
    expect(mergeText(base, local, local)).toBe(local)
    const both = mergeText("текст", "текст\n" + img1, "текст\n" + img1)
    expect(both).toBe("текст\n" + img1)
  })

  it("вставка-продолжение другой — конфликт (hel/hello)", () => {
    expect(mergeText("строка", "строка\nhel", "строка\nhello")).toBeNull()
    expect(mergeText("строка", "строка\nhello", "строка\nhel")).toBeNull()
    expect(mergeText("", "hel", "hello world")).toBeNull()
  })

  it("вставки в одну точку: общий префикс/суффикс один раз, остатки по содержимому", () => {
    const base = "а\nя"
    const local = "а\nобщее\nб-локальное\nобщий хвост\nя"
    const remote = "а\nобщее\nа-удалённое\nобщий хвост\nя"
    const expected =
      "а\nобщее\nа-удалённое\nб-локальное\nобщий хвост\nя"
    expect(mergeText(base, local, remote)).toBe(expected)
    // Порядок не зависит от того, чья версия локальная.
    expect(mergeText(base, remote, local)).toBe(expected)
  })

  it("вставка на границе заменённого диапазона применяется вместе", () => {
    const base = "а\nб\nв"
    // Вставка перед заменённой строкой.
    expect(mergeText(base, "а\nБ\nв", "а\nх\nб\nв")).toBe("а\nх\nБ\nв")
    // Вставка после заменённой строки.
    expect(mergeText(base, "а\nБ\nв", "а\nб\nх\nв")).toBe("а\nБ\nх\nв")
    // Удаление кончается там, где начинается вставка.
    expect(mergeText(base, "а\nв", "а\nб\nх\nв")).toBe("а\nх\nв")
    expect(mergeText(base, "а\nб\nх\nв", "а\nв")).toBe("а\nх\nв")
  })

  it("вставка строго внутри заменённого диапазона — конфликт", () => {
    expect(mergeText("а\nб\nв\nг", "а\nБВ\nг", "а\nб\nх\nв\nг")).toBeNull()
  })

  it("обе стороны удалили одну строку / одна удалила, другая правила соседнюю", () => {
    expect(mergeText("а\nб\nв", "а\nв", "а\nв")).toBe("а\nв")
    expect(mergeText("а\nб\nв", "а\nв", "а\nб\nВ")).toBe("а\nВ")
    // Удаление против правки той же строки — конфликт.
    expect(mergeText("а\nб\nв", "а\nв", "а\nБ\nв")).toBeNull()
  })

  it("CRLF нормализуется в LF, хвостовые пробелы не конфликт", () => {
    const base = "первый\r\nвторой\r\nтретий"
    const local = "первый  \nвторой\nтретий"
    const remote = "первый\r\nвторой\r\nтретий правка"
    expect(mergeText(base, local, remote))
      .toBe("первый  \nвторой\nтретий правка")
  })

  it("маркеры задач: обе стороны пометили одну строку — один маркер", () => {
    const idA = "11111111-1111-4111-8111-111111111111"
    const idB = "22222222-2222-4222-8222-222222222222"
    const base = "- [ ] дело\n- [ ] другое"
    const local = `- [ ] дело <!-- muninn-task:${idA} -->\n- [ ] другое`
    const remote = `- [ ] дело <!-- muninn-task:${idB} -->\n- [ ] другое правка`
    const merged = mergeText(base, local, remote)!
    expect(merged.match(/muninn-task:/g)).toHaveLength(1)
    expect(merged).toContain("другое правка")
    // Детерминированно и симметрично.
    expect(mergeText(base, remote, local)).toBe(merged)
    // Короткий маркер из брифа тоже распознаётся.
    expect(mergeText(
      "- [ ] дело\nхвост",
      "- [ ] дело <!-- task:aaa -->\nхвост",
      "- [ ] дело <!-- task:bbb -->\nхвост правка"
    )!.match(/task:/g)).toHaveLength(1)
  })

  it("маркер задачи переживает правку той же строки другой стороной", () => {
    const id = "11111111-1111-4111-8111-111111111111"
    const base = "- [ ] дело\nхвост"
    const local = `- [ ] дело <!-- muninn-task:${id} -->\nхвост`
    const remote = "- [x] дело сделано\nхвост"
    expect(mergeText(base, local, remote))
      .toBe(`- [x] дело сделано <!-- muninn-task:${id} -->\nхвост`)
  })

  it("слишком большой LCS — null, а не зависание", () => {
    const lines = (prefix: string) =>
      Array.from({ length: 3000 }, (_, i) => prefix + i).join("\n")
    expect(mergeText(lines("база-"), lines("моя-"), lines("чужая-")))
      .toBeNull()
    // Та же большая заметка с маленькими правками по краям сливается:
    // общие начало/конец отрезаются до таблицы.
    const base = lines("строка-")
    const local = "правка\n" + base.split("\n").slice(1).join("\n")
    const remote = base.split("\n").slice(0, -1).join("\n") + "\nправка2"
    const merged = mergeText(base, local, remote)!
    expect(merged.startsWith("правка\nстрока-1")).toBe(true)
    expect(merged.endsWith("строка-2998\nправка2")).toBe(true)
  })

  it("пустой предок и пустые стороны", () => {
    expect(mergeText("", "", "")).toBe("")
    expect(mergeText("", "текст", "")).toBe("текст")
    expect(mergeText("текст", "", "текст")).toBe("")
    expect(mergeText("", "б", "а")).toBe("а\nб")
  })
})

describe("mergeText: fuzz", () => {
  const alphabet = ["альфа", "бета", "", "гамма", "- [ ] дело", "альфа"]

  const randomLines = (rand: () => number, count: number) =>
    Array.from({ length: count },
      () => alphabet[Math.floor(rand() * alphabet.length)])

  const randomEdit = (rand: () => number, lines: string[], tag: string) => {
    const result = lines.slice()
    const edits = 1 + Math.floor(rand() * 3)
    for (let e = 0; e < edits; e++) {
      const at = Math.floor(rand() * (result.length + 1))
      const kind = rand()
      if (kind < 0.4) {
        result.splice(at, 0, tag + "-" + e + "-" + Math.floor(rand() * 100))
      } else if (kind < 0.7 && result.length) {
        result.splice(Math.min(at, result.length - 1), 1)
      } else if (result.length) {
        result[Math.min(at, result.length - 1)] =
          tag + "-правка-" + Math.floor(rand() * 100)
      }
    }
    return result
  }

  it("слияние с собой тождественно, симметрично, одна сторона неизменна", () => {
    const rand = rng(20261223)
    for (let trial = 0; trial < 2000; trial++) {
      const base = randomLines(rand, Math.floor(rand() * 12))
      const a = randomEdit(rand, base, "a")
      const b = randomEdit(rand, base, "b")
      const baseText = base.join("\n")
      const aText = a.join("\n")
      const bText = b.join("\n")
      expect(mergeText(baseText, aText, aText)).toBe(aText)
      expect(mergeText(baseText, baseText, bText)).toBe(bText)
      expect(mergeText(baseText, aText, baseText)).toBe(aText)
      expect(mergeText(baseText, aText, bText))
        .toBe(mergeText(baseText, bText, aText))
    }
  })

  it("чужие вставленные строки не теряются и не дублируются", () => {
    const rand = rng(42)
    for (let trial = 0; trial < 500; trial++) {
      const base = randomLines(rand, 3 + Math.floor(rand() * 8))
      const insert = (lines: string[], tag: string) => {
        const result = lines.slice()
        const markers: string[] = []
        const count = 1 + Math.floor(rand() * 3)
        for (let k = 0; k < count; k++) {
          const marker = tag + "-метка-" + trial + "-" + k
          markers.push(marker)
          result.splice(
            Math.floor(rand() * (result.length + 1)), 0, marker)
        }
        return { result, markers }
      }
      const a = insert(base, "a")
      const b = insert(base, "b")
      const merged = mergeText(
        base.join("\n"), a.result.join("\n"), b.result.join("\n"))
      expect(merged).not.toBeNull()
      const mergedLines = merged!.split("\n")
      for (const marker of [...a.markers, ...b.markers]) {
        expect(mergedLines.filter(line => line === marker)).toHaveLength(1)
      }
      // Все строки базы на месте (удалений не было).
      for (const line of base) {
        expect(mergedLines.filter(item => item === line).length)
          .toBeGreaterThanOrEqual(base.filter(item => item === line).length)
      }
    }
  })
})

describe("textChanges", () => {
  it("равные тексты — нет изменений, правка внутри строки минимальна", () => {
    expect(textChanges("текст", "текст")).toEqual([])
    expect(apply("привет мир",
      textChanges("привет мир", "привет, мир!"))).toBe("привет, мир!")
    const changes = textChanges("абвгд", "абХгд")
    expect(changes).toEqual([{ from: 2, to: 3, insert: "Х" }])
  })

  it("правки двух абзацев — два куска, курсор между ними не трогается", () => {
    const before = "первый\n\nсередина\n\nтретий"
    const after = "ПЕРВЫЙ\n\nсередина\n\nТРЕТИЙ"
    const changes = textChanges(before, after)
    expect(changes).toHaveLength(2)
    expect(apply(before, changes)).toBe(after)
    const middle = before.indexOf("середина")
    expect(changes[0].to).toBeLessThanOrEqual(middle)
    expect(changes[1].from).toBeGreaterThan(middle)
  })

  it("fuzz: применение кусков точно превращает before в after", () => {
    const rand = rng(777)
    const alphabet = ["а", "б", "\n", " ", "слово", "\r\n", ""]
    const randomText = () => Array.from(
      { length: Math.floor(rand() * 40) },
      () => alphabet[Math.floor(rand() * alphabet.length)]).join("")
    for (let trial = 0; trial < 2000; trial++) {
      const before = randomText()
      // after — случайная правка before, а не независимый текст:
      // так куски обязаны быть маленькими, а не заменой целиком.
      let after = before
      for (let e = 0; e < 3; e++) {
        const at = Math.floor(rand() * (after.length + 1))
        const del = Math.floor(rand() * 5)
        after = after.slice(0, at) + randomText().slice(0, 6) +
          after.slice(at + del)
      }
      const changes = textChanges(before, after)
      expect(apply(before, changes)).toBe(after)
      for (let k = 1; k < changes.length; k++) {
        expect(changes[k].from).toBeGreaterThanOrEqual(changes[k - 1].to)
      }
      for (const change of changes) {
        expect(change.from).toBeLessThanOrEqual(change.to)
        expect(change.to).toBeLessThanOrEqual(before.length)
      }
    }
  })
})
