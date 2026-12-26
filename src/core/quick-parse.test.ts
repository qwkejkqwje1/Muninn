import { describe, expect, it } from "vitest"
import { buildCapture, parseQuick } from "./quick-parse"

// Суббота, 19 декабря 2026
const NOW = new Date(2026, 11, 19, 10, 30)

describe("быстрый ввод: сроки", () => {
  const due = (text: string) => parseQuick(text, NOW).due

  it("сегодня, завтра, послезавтра", () => {
    expect(due("позвонить сегодня")).toBe("2026-12-19")
    expect(due("позвонить завтра")).toBe("2026-12-20")
    expect(due("позвонить послезавтра")).toBe("2026-12-21")
  })

  it("через N дней, неделю, месяц", () => {
    expect(due("сдать через 3 дня")).toBe("2026-12-22")
    expect(due("сдать через неделю")).toBe("2026-12-26")
    expect(due("сдать через 2 недели")).toBe("2027-01-02")
    expect(due("сдать через месяц")).toBe("2027-01-19")
  })

  it("день недели — ближайший строго после сегодня", () => {
    expect(due("отчёт в понедельник")).toBe("2026-12-21")
    expect(due("отчёт в пятницу")).toBe("2026-12-25")
    // сегодня суббота: «в субботу» — следующая, а не сегодня
    expect(due("уборка в субботу")).toBe("2026-12-26")
    expect(due("отчёт во вторник")).toBe("2026-12-22")
  })

  it("явные даты", () => {
    expect(due("сдать до 25.12")).toBe("2026-12-25")
    expect(due("сдать 25.12.2027")).toBe("2027-12-25")
    expect(due("сдать 2027-02-03")).toBe("2027-02-03")
  })

  it("дата без года, которая уже прошла, — следующий год", () => {
    expect(due("день рождения 5.01")).toBe("2027-01-05")
  })

  it("несуществующая дата не разбирается", () => {
    expect(due("встреча 31.02")).toBeUndefined()
  })

  it("на следующей неделе, в выходные, в конце недели и месяца", () => {
    // сегодня суббота 19.12: следующая неделя — понедельник 21.12
    expect(due("отчёт на следующей неделе")).toBe("2026-12-21")
    expect(due("уборка в выходные")).toBe("2026-12-19")
    expect(due("сдать в конце недели")).toBe("2026-12-25")
    expect(due("оплатить в конце месяца")).toBe("2026-12-31")
    expect(parseQuick("отчёт на следующей неделе", NOW).text).toBe("отчёт")
  })

  it("слова внутри других слов не считаются датой", () => {
    expect(due("завтрак с командой")).toBeUndefined()
    expect(due("сегодняшний отчёт")).toBeUndefined()
  })
})

describe("быстрый ввод: папка и приоритет", () => {
  it("вынимает @папку и вложенный путь", () => {
    expect(parseQuick("купить хлеб @Дом", NOW).folder).toBe("Дом")
    expect(parseQuick("план @Работа/Проекты", NOW).folder).toBe("Работа/Проекты")
    expect(parseQuick('план @"Моя папка" завтра', NOW).folder).toBe("Моя папка")
  })

  it("e-mail не принимается за папку", () => {
    expect(parseQuick("писать на ivan@example.com", NOW).folder).toBeUndefined()
  })

  it("восклицательные знаки — приоритет", () => {
    expect(parseQuick("срочно !!!", NOW).priority).toBe(3)
    expect(parseQuick("важно !!", NOW).priority).toBe(2)
    expect(parseQuick("обычно ! ещё", NOW).priority).toBe(1)
    expect(parseQuick("Ура!", NOW).priority).toBe(0)
  })

  it("текст очищается от разобранных токенов", () => {
    expect(parseQuick("Купить молоко завтра @Дом !!", NOW).text)
      .toBe("Купить молоко")
  })
})

describe("сборка заметки по режиму", () => {
  it("задача в формате Obsidian Tasks", () => {
    const c = buildCapture("task", "Купить молоко завтра @Дом !!", NOW)!
    expect(c.body).toBe("- [ ] Купить молоко ⏫ 📅 2026-12-20")
    expect(c.folder).toBe("Дом")
    expect(c.title).toBe("Купить молоко")
  })

  it("обычная заметка: даты остаются текстом, папка вынимается", () => {
    const c = buildCapture("note", "Встреча завтра @Работа\nдетали", NOW)!
    expect(c.body).toBe("Встреча завтра\nдетали")
    expect(c.folder).toBe("Работа")
  })

  it("чеклист: пункт на строку, у каждого свой срок", () => {
    const c = buildCapture("checklist", "- молоко\nхлеб завтра\n\n[ ] сыр !", NOW)!
    expect(c.body.split("\n")).toEqual([
      "- [ ] молоко",
      "- [ ] хлеб 📅 2026-12-20",
      "- [ ] сыр 🔼"
    ])
  })

  it("пустой ввод ничего не создаёт", () => {
    expect(buildCapture("task", "   ", NOW)).toBeNull()
    expect(buildCapture("task", "завтра", NOW)).toBeNull()
    expect(buildCapture("checklist", "\n \n", NOW)).toBeNull()
  })

  it("в обычной заметке @имя — папка только если такая папка есть", () => {
    const known = ["Работа", "Дом/Ремонт"]
    expect(buildCapture("note", "созвон с @ivan", NOW, known)!.body)
      .toBe("созвон с @ivan")
    expect(buildCapture("note", "созвон с @ivan", NOW, known)!.folder)
      .toBeUndefined()
    const c = buildCapture("note", "план @работа", NOW, known)!
    expect(c.folder).toBe("Работа")
    expect(c.body).toBe("план")
  })
})
