import { describe, expect, it } from "vitest"

import type { Note } from "./models"
import {
  buildLinkIndex,
  parsedLinks,
  parseWikiLinks,
  planRename,
  renameLinks,
  resolveTitle
} from "./links"
import {
  dailyName,
  dailyTemplate,
  fillTemplate,
  findDaily,
  templateNotes
} from "./templates"
import { graphData } from "./graph-data"
import {
  headingOf,
  inlineTokens,
  outlineOf,
  toggleTaskLine
} from "./editor/markdown-tokens"
import {
  remarkWikiLinks,
  wikiTitleFromHref,
  WIKI_HREF_PREFIX
} from "./editor/remark-wiki"

// Тесты этапа 0.4.0: 13 сценариев Astra переведены с node:test
// на vitest и дополнены по заданию (переименование, шаблоны,
// daily, remark-плагин, outline).

function note(partial: Partial<Note> & { id: string }): Note {
  return {
    title: "",
    body: "",
    folder: "Входящие",
    tags: [],
    images: [],
    color: "default",
    pinned: false,
    archived: false,
    deleted: false,
    created: 0,
    updated: 0,
    ...partial
  }
}

const notes: Note[] = [
  note({
    id: "1",
    title: " тест ",
    body: "[[идея]]",
    folder: "X",
    tags: ["a"],
    updated: 1
  }),
  note({
    id: "2",
    title: "Идея",
    body: "[[ ТЕСТ | A ]] [[тест]]",
    folder: "X",
    updated: 2
  }),
  note({
    id: "3",
    title: "тест",
    body: "",
    folder: "Y",
    tags: ["a"],
    updated: 3
  })
]

describe("parseWikiLinks", () => {
  it("подпись и пробелы", () => {
    expect(parseWikiLinks("![[ x | y ]]")).toEqual([
      { title: "x", alias: "y", from: 1, to: 12 }
    ])
  })

  it("вложенные скобки не создают ложную ссылку", () => {
    expect(
      parseWikiLinks("[[a [[b]] ]] [[ ]] [[a[b]]]")
    ).toEqual([])
  })

  it("ссылка не пересекает строку", () => {
    expect(parseWikiLinks("[[а\nб]] [[в]]")).toEqual([
      { title: "в", alias: "", from: 8, to: 13 }
    ])
  })

  it("несколько ссылок в строке с позициями", () => {
    const links = parseWikiLinks("x [[А]] y [[Б|б]]")
    expect(links.map(l => l.title)).toEqual(["А", "Б"])
    expect(links[1].alias).toBe("б")
  })
})

describe("buildLinkIndex", () => {
  it("индекс, дубли и backlinks", () => {
    const index = buildLinkIndex(notes)
    // Дубли заголовка: первой — последняя изменённая.
    expect(index.byTitle.get("тест")?.[0].id).toBe("3")
    expect([...(index.outgoing.get("2") ?? [])]).toEqual(["3"])
    expect(index.backlinks.get("3")?.get("2")).toContain("ТЕСТ")
    expect(index.backlinks.get("1")?.size).toBe(0)
    expect(resolveTitle(index, " ИДЕЯ ")?.id).toBe("2")
    expect(resolveTitle(index, "нет такой")).toBeUndefined()
  })

  it("архив и корзина вне индекса", () => {
    const index = buildLinkIndex([
      { ...notes[0], deleted: true },
      { ...notes[1], archived: true }
    ])
    expect(index.byTitle.size).toBe(0)
  })

  it("контекст backlink — строка со ссылкой", () => {
    const index = buildLinkIndex([
      note({ id: "a", title: "Цель" }),
      note({
        id: "b",
        title: "Источник",
        body: "первая строка\nважно: [[Цель]] тут\nтретья"
      })
    ])
    expect(index.backlinks.get("a")?.get("b"))
      .toBe("важно: [[Цель]] тут")
  })
})

describe("переименование", () => {
  it("сохраняет подпись", () => {
    expect(renameLinks(notes[1].body, "тест", "Z"))
      .toBe("[[Z|A]] [[Z]]")
  })

  it("planRename пропускает саму заметку, архив и корзину", () => {
    const plan = planRename(
      [
        note({ id: "1", title: "Старое", body: "[[Старое]]" }),
        note({ id: "2", title: "Другая", body: "[[старое]]" }),
        note({
          id: "3",
          title: "Архив",
          body: "[[Старое]]",
          archived: true
        }),
        note({ id: "4", title: "Без ссылок", body: "текст" })
      ],
      "1",
      "Старое",
      "Новое"
    )
    expect(plan).toEqual([
      {
        note: expect.objectContaining({ id: "2" }),
        body: "[[Новое]]"
      }
    ])
  })

  it("planRename пуст при том же заголовке", () => {
    expect(planRename(notes, "1", "тест", " Тест ")).toEqual([])
    expect(planRename(notes, "1", "", "Новое")).toEqual([])
  })
})

describe("шаблоны и дневник", () => {
  const date = new Date(2026, 11, 19, 8, 4)

  it("локальная дата и форматы", () => {
    expect(dailyName(date)).toBe("2026-12-19")
    expect(dailyName(date, "DD.MM.YYYY")).toBe("19.12.2026")
    expect(dailyName(date, "DD-MM-YYYY")).toBe("19-12-2026")
  })

  it("подстановка плейсхолдеров", () => {
    expect(
      fillTemplate(
        "{{title}} {{time}} {{date}} {{title}} {{unknown}}",
        "A",
        date
      )
    ).toBe("A 08:04 2026-12-19 A {{unknown}}")
  })

  it("шаблоны и шаблон дневника", () => {
    const all = [
      note({ id: "1", title: "Встреча", folder: "Шаблоны" }),
      note({ id: "2", title: "Дневник", folder: "Шаблоны" }),
      note({
        id: "3",
        title: "Старый",
        folder: "Шаблоны",
        archived: true
      }),
      note({ id: "4", title: "Обычная" })
    ]
    expect(templateNotes(all).map(n => n.id)).toEqual(["1", "2"])
    expect(dailyTemplate(all)?.id).toBe("2")
  })

  it("findDaily находит заметку дня, повторный клик не плодит", () => {
    const all = [
      note({
        id: "1",
        title: "2026-12-19",
        folder: "Дневник",
        updated: 5
      }),
      note({
        id: "2",
        title: "2026-12-19",
        folder: "Входящие",
        updated: 9
      })
    ]
    expect(findDaily(all, date)?.id).toBe("1")
    expect(findDaily(all, new Date(2026, 11, 20)))
      .toBeUndefined()
  })
})

describe("graphData", () => {
  it("узлы и рёбра", () => {
    const graph = graphData(notes)
    expect(graph.nodes.length).toBe(3)
    expect(graph.edges).toEqual([
      ["1", "2"],
      ["2", "3"]
    ])
    expect(graph.total).toBe(3)
  })

  it("фильтр не меняет разрешение дублей", () => {
    expect(graphData(notes, { folder: "X" }).edges)
      .toEqual([["1", "2"]])
  })

  it("глубина локального графа и фильтры", () => {
    expect(
      graphData(notes, { root: "1", depth: 1 }).nodes.length
    ).toBe(2)
    expect(
      graphData(notes, { root: "1", depth: 2 }).nodes.length
    ).toBe(3)
    expect(
      graphData(notes, { folder: "Y", connected: true })
        .nodes.length
    ).toBe(0)
    expect(graphData(notes, { tag: "a" }).nodes.length).toBe(2)
  })

  it("корень локального графа первый", () => {
    const graph = graphData(notes, { root: "2", depth: 1 })
    expect(graph.nodes[0].note.id).toBe("2")
  })

  it("шаблоны скрыты по умолчанию", () => {
    const all = [
      note({ id: "1", title: "А", body: "[[Шаблон]]" }),
      note({ id: "2", title: "Шаблон", folder: "Шаблоны" })
    ]
    expect(graphData(all).nodes.length).toBe(1)
    expect(
      graphData(all, { templates: true }).nodes.length
    ).toBe(2)
  })

  it("ограничение 2000 узлов с честным total", () => {
    const many = Array.from({ length: 2010 }, (_, i) =>
      note({ id: String(i), title: "Н" + i })
    )
    const graph = graphData(many)
    expect(graph.nodes.length).toBe(2000)
    expect(graph.total).toBe(2010)
  })

  it("степень узла по входящим и исходящим", () => {
    const graph = graphData(notes)
    const byId = new Map(
      graph.nodes.map(n => [n.note.id, n.degree])
    )
    expect(byId.get("2")).toBe(2)
    expect(byId.get("3")).toBe(1)
  })
})

describe("markdown-tokens", () => {
  it("чекбокс сохраняет UUID маркера", () => {
    const line =
      "- [ ] текст <!-- muninn-task:32fea373-0a87-4ce6-a612-34f902c14926 -->"
    expect(toggleTaskLine(line)).toBe(line.replace("[ ]", "[x]"))
    expect(toggleTaskLine(toggleTaskLine(line))).toBe(line)
  })

  it("оформление и заголовок", () => {
    expect(
      inlineTokens("**а** *б* ==в== `г` ~~д~~").map(t => t.kind)
    ).toEqual(["bold", "italic", "highlight", "code", "strike"])
    expect(headingOf("## Тема")?.text).toBe("Тема")
    expect(headingOf("## Тема")?.level).toBe(2)
    expect(headingOf("не заголовок")).toBeNull()
  })

  it("outline пропускает fenced блоки", () => {
    const body = "# Один\nтекст\n```\n# не заголовок\n```\n## Два"
    expect(outlineOf(body).map(item => item.text))
      .toEqual(["Один", "Два"])
    expect(outlineOf(body)[1].offset)
      .toBe(body.indexOf("## Два"))
  })
})

describe("remarkWikiLinks", () => {
  it("текст со ссылкой становится link-узлом", () => {
    const tree = {
      type: "root",
      children: [{
        type: "paragraph",
        children: [{
          type: "text",
          value: "см. [[Идея|подпись]] и [[Нет такой]]"
        }]
      }]
    }
    remarkWikiLinks()(tree as never)
    const children = tree.children[0].children as unknown as {
      type: string
      url?: string
      value?: string
      children?: { value?: string }[]
    }[]
    expect(children.map(c => c.type))
      .toEqual(["text", "link", "text", "link"])
    expect(children[1].url)
      .toBe(WIKI_HREF_PREFIX + encodeURIComponent("Идея"))
    expect(children[1].children?.[0].value).toBe("подпись")
    expect(wikiTitleFromHref(children[3].url)).toBe("Нет такой")
    expect(wikiTitleFromHref("https://example.com")).toBeNull()
  })

  it("код и существующие ссылки не трогаются", () => {
    const tree = {
      type: "root",
      children: [{
        type: "paragraph",
        children: [
          { type: "inlineCode", value: "[[Идея]]" },
          {
            type: "link",
            url: "https://example.com",
            children: [{ type: "text", value: "[[Идея]]" }]
          }
        ]
      }]
    }
    remarkWikiLinks()(tree as never)
    const children = tree.children[0].children as unknown as {
      type: string
      value?: string
      children?: { value?: string }[]
    }[]
    expect(children[0].value).toBe("[[Идея]]")
    expect(children[1].children?.[0].value).toBe("[[Идея]]")
  })
})

describe("parsedLinks кэш", () => {
  it("тот же объект заметки — тот же разбор, новое тело — новый", () => {
    const note = {
      id: "x", title: "A", body: "[[B]]", folder: "", tags: [],
      images: [], color: "default", pinned: false, archived: false,
      deleted: false, created: 0, updated: 0
    } as Note
    const first = parsedLinks(note)
    expect(parsedLinks(note)).toBe(first)
    note.body = "[[C]]"
    const second = parsedLinks(note)
    expect(second).not.toBe(first)
    expect(second[0].title).toBe("C")
  })
})
