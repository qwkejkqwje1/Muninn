import {
  Annotation,
  EditorState,
  Transaction,
  StateField,
  type Range
} from "@codemirror/state"
import {
  Decoration,
  EditorView,
  WidgetType,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder
} from "@codemirror/view"
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo
} from "@codemirror/commands"
import { markdown } from "@codemirror/lang-markdown"
import {
  codeFolding,
  foldGutter,
  foldKeymap,
  foldService,
  unfoldAll
} from "@codemirror/language"
import {
  openSearchPanel,
  search,
  searchKeymap
} from "@codemirror/search"
import { autocompletion } from "@codemirror/autocomplete"

import { applyFormatting } from "../../core/editor/formatting"
import { textChanges } from "../../core/merge-text"
import {
  headingOf,
  inlineTokens,
  taskLineOf
} from "../../core/editor/markdown-tokens"
import { toggleTaskAtLine } from "../../core/tasks"
import {
  normalizeTitle,
  parseWikiLinks
} from "../../core/links"
import type {
  MarkdownEditorHandle,
  MarkdownEditorProps
} from "./MarkdownEditor"

// Этот модуль грузится только динамическим импортом из
// MarkdownEditor: CodeMirror — отдельный чанк, основной бандл
// и экран разблокировки его не тянут.

const externalChange = Annotation.define<boolean>()
const refreshDecorations = Annotation.define<boolean>()

class InlineImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly index: number,
    readonly onOpen?: (index: number) => void
  ) {
    super()
  }

  eq(other: InlineImageWidget) {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.index === this.index
    )
  }

  toDOM() {
    const wrap = document.createElement("span")
    wrap.className = "cm-inline-img-wrap"
    const img = document.createElement("img")
    img.src = this.src
    img.alt = this.alt
    img.className = "cm-inline-img"
    img.loading = "lazy"
    img.title = this.alt ? `${this.alt} — клик откроет галерею` : "Открыть в галерее"
    img.addEventListener("mousedown", e => {
      e.preventDefault()
      this.onOpen?.(this.index)
    })
    wrap.appendChild(img)
    return wrap
  }
}

class CheckWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }

  eq(other: CheckWidget) {
    return other.checked === this.checked
  }

  toDOM(view: EditorView) {
    const input = document.createElement("input")
    input.type = "checkbox"
    input.checked = this.checked
    input.className = "cm-task-check"
    input.setAttribute("aria-label", "Выполнено")
    input.addEventListener("change", () => {
      // Переключение меняет только символ состояния: текст и
      // маркер muninn-task в конце строки сохраняются.
      const line = view.state.doc.lineAt(view.posAtDOM(input))
      // 1.0.30 (Т1): то же выполнение, что из списка: дата и
      // следующий повтор, одной операцией по всему черновику.
      const body = view.state.doc.toString()
      const next = toggleTaskAtLine(body, line.number - 1)
      if (next !== body)
        view.dispatch({ changes: { from: 0, to: body.length, insert: next } })
    })
    return input
  }
}

interface DecorationState {
  decorations: ReturnType<typeof Decoration.set>
  atomic: ReturnType<typeof Decoration.set>
}

export interface MountedEditor {
  handle: MarkdownEditorHandle
  // Внешняя замена текста (не из редактора): черновик в React
  // изменился не через ввод. Курсор сохраняется, насколько можно.
  syncExternal: (value: string) => void
  refresh: () => void
  destroy: () => void
}

function imageFilesOf(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter(f => f.type.startsWith("image/"))
}

export function mount(
  host: HTMLElement,
  propsRef: { current: MarkdownEditorProps },
  initial: {
    value: string
    selectionStart: number
    selectionEnd: number
    focused: boolean
  }
): MountedEditor {
  async function insertImages(
    view: EditorView, files: File[], position: number
  ) {
    const handler = propsRef.current.onImageFiles
    if (!handler) return
    let snippets: string[] = []
    try { snippets = await handler(files) } catch { return }
    placeSnippets(view, snippets, position)
  }

  // Вставка блока в позицию: отдельной строкой, курсор после него.
  function placeSnippets(
    view: EditorView, snippets: string[], position: number
  ) {
    if (!snippets.length) return
    const doc = view.state.doc
    const at = Math.min(position, doc.length)
    const line = doc.lineAt(at)
    const before = line.text.slice(0, at - line.from).trim()
    const text = (before ? "\n" : "") + snippets.join("\n\n") + "\n"

    view.dispatch({
      changes: { from: at, to: at, insert: text },
      selection: { anchor: at + text.length },
      userEvent: "input.paste"
    })
    view.focus()
  }

  function render(state: EditorState): DecorationState {
    const ranges: Range<Decoration>[] = []
    const atomic: Range<Decoration>[] = []
    const titles = propsRef.current.titles
    let fenced = false

    for (let i = 1; i <= state.doc.lines; i++) {
      const line = state.doc.line(i)
      const { from, to, text } = line
      const active =
        state.selection.main.head >= from &&
        state.selection.main.head <= to

      const lineClass = (cls: string) =>
        ranges.push(Decoration.line({ class: cls }).range(from))
      const mark = (
        a: number,
        b: number,
        cls: string,
        attributes?: Record<string, string>
      ) => {
        if (b > a) {
          ranges.push(
            Decoration.mark({ class: cls, attributes })
              .range(from + a, from + b)
          )
        }
      }
      // Маркеры форматирования приглушены, на строке курсора
      // видны сильнее: текст остаётся честным Markdown.
      const syntax = (a: number, b: number) =>
        mark(a, b, active ? "cm-syntax cm-syntax-active" : "cm-syntax")

      if (/^```/.test(text)) {
        fenced = !fenced
        lineClass("cm-code-line")
        continue
      }
      if (fenced) {
        lineClass("cm-code-line")
        continue
      }

      const heading = headingOf(text)
      if (heading) {
        lineClass("cm-heading cm-h" + heading.level)
        syntax(0, heading.prefix)
      }

      const callout = /^>\s*\[!(\w+)\]/.exec(text)
      if (callout) {
        lineClass("cm-callout cm-callout-" + callout[1].toLowerCase())
      }

      if (text.startsWith("> ")) {
        lineClass("cm-quote")
        syntax(0, 2)
      }

      const task = taskLineOf(text)
      if (task) {
        const indent = task.prefix - 6
        ranges.push(
          Decoration.replace({
            widget: new CheckWidget(task.checked)
          }).range(from + indent, from + task.prefix - 1)
        )
        if (task.checked) lineClass("cm-task-done")
      }

      // Маркер задачи — служебные данные, в редакторе скрыт и
      // атомарен для курсора, чтобы случайно не разрезать UUID.
      for (const match of text.matchAll(
        /[ \t]*<!--\s*muninn-task:[^>]*-->/g
      )) {
        const start = from + (match.index ?? 0)
        const end = start + match[0].length
        const hidden = Decoration.replace({})
        ranges.push(hidden.range(start, end))
        atomic.push(hidden.range(start, end))
      }

      for (const token of inlineTokens(text)) {
        mark(token.from, token.to, "cm-" + token.kind)
        if (token.marker) {
          syntax(token.from, token.from + token.marker)
          syntax(token.to - token.marker, token.to)
        }
      }

      // Инлайн-превью вложений ![alt](muninn-img:<id>) прямо в редакторе
      const images = propsRef.current.images
      if (images && images.length && text.includes("muninn-img:")) {
        for (const match of text.matchAll(
          /!\[([^\]]*)\]\(muninn-img:([a-f0-9-]+)\)/gi
        )) {
          const id = match[2].toLowerCase()
          const idx = images.findIndex(img => img.id.toLowerCase() === id)
          if (idx < 0) continue
          const img = images[idx]
          const src = img.thumb
            ? `data:${img.thumbType ?? "image/webp"};base64,${img.thumb}`
            : img.data
              ? `data:${img.type};base64,${img.data}`
              : ""
          const start = match.index ?? 0
          const end = start + match[0].length
          // Служебная разметка всегда скрыта и удаляется целиком.
          const marker = Decoration.replace({}).range(from + start, from + end)
          ranges.push(marker)
          atomic.push(marker)
          if (!src) continue
          ranges.push(
            Decoration.widget({
              widget: new InlineImageWidget(
                src,
                match[1] || img.name,
                idx,
                propsRef.current.onOpenImage
              ),
              side: 1
            }).range(from + end)
          )
        }
      }

      for (const link of parseWikiLinks(text)) {
        const count =
          titles.get(normalizeTitle(link.title))?.length ?? 0
        mark(
          link.from,
          link.to,
          "cm-wiki" +
            (!count
              ? " cm-wiki-missing"
              : count > 1
                ? " cm-wiki-duplicate"
                : ""),
          {
            "data-wiki-title": link.title,
            title: !count
              ? "Ctrl + клик — создать заметку"
              : count > 1
                ? `${count} заметок с этим заголовком · откроется последняя изменённая`
                : "Ctrl + клик — открыть заметку"
          }
        )
      }
    }

    return {
      decorations: Decoration.set(ranges, true),
      atomic: Decoration.set(atomic, true)
    }
  }

  const decorationField = StateField.define<DecorationState>({
    create: render,
    update: (old, tr) =>
      tr.docChanged ||
      tr.selection ||
      tr.annotation(refreshDecorations)
        ? render(tr.state)
        : old,
    provide: field => [
      EditorView.decorations.from(field, value => value.decorations),
      EditorView.atomicRanges.of(
        view => view.state.field(field).atomic
      )
    ]
  })

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: initial.value,
      selection: {
        anchor: Math.min(initial.selectionStart, initial.value.length),
        head: Math.min(initial.selectionEnd, initial.value.length)
      },
      extensions: [
        markdown(),
        history(),
        codeFolding(),
        foldGutter({ openText: "⌄", closedText: "›" }),
        foldService.of((state, lineStart, lineEnd) => {
          const heading = headingOf(
            state.doc.lineAt(lineStart).text
          )
          if (!heading) return null
          let to = lineEnd
          for (
            let i = state.doc.lineAt(lineStart).number + 1;
            i <= state.doc.lines;
            i++
          ) {
            const next = state.doc.line(i)
            const nextHeading = headingOf(next.text)
            if (nextHeading && nextHeading.level <= heading.level) {
              break
            }
            to = next.to
          }
          return to > lineEnd ? { from: lineEnd, to } : null
        }),
        EditorView.lineWrapping,
        highlightActiveLine(),
        placeholder("Начните писать…"),
        propsRef.current.lineNumbers ? lineNumbers() : [],
        search({ top: true }),
        EditorState.phrases.of({
          Find: "Найти",
          Replace: "Заменить",
          next: "далее",
          previous: "назад",
          all: "все",
          replace: "заменить",
          "replace all": "заменить всё",
          "match case": "регистр",
          "by word": "по словам",
          regexp: "рег. выражение",
          close: "закрыть"
        }),
        decorationField,
        autocompletion({
          override: [
            context => {
              const match = context.matchBefore(
                /\[\[[^\[\]|\n]*/
              )
              if (!match) return null
              const options = [...propsRef.current.titles.values()]
                .filter(group => group[0].title.trim())
                .map(group => ({
                  label: group[0].title,
                  detail: group.length > 1
                    ? `${group.length} совпадений · последняя изменённая`
                    : group[0].folder,
                  apply(
                    editorView: EditorView,
                    _completion: unknown,
                    from: number,
                    to: number
                  ) {
                    const end =
                      editorView.state.sliceDoc(to, to + 2) === "]]"
                        ? to + 2
                        : to
                    const insert = group[0].title + "]]"
                    editorView.dispatch({
                      changes: { from, to: end, insert },
                      selection: {
                        anchor: from + insert.length
                      }
                    })
                  }
                }))
              return { from: match.from + 2, options }
            }
          ]
        }),
        keymap.of([
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
          ...defaultKeymap
        ]),
        EditorView.domEventHandlers({
          paste(event, view) {
            const files = imageFilesOf(event.clipboardData?.files)
            if (!files.length || !propsRef.current.onImageFiles) {
              return false
            }
            // stopPropagation: общий обработчик вставки в Editor
            // не должен добавить те же файлы второй раз.
            event.preventDefault()
            event.stopPropagation()
            void insertImages(view, files, view.state.selection.main.head)
            return true
          },
          drop(event, view) {
            const files = imageFilesOf(event.dataTransfer?.files)
            if (!files.length || !propsRef.current.onImageFiles) {
              return false
            }
            event.preventDefault()
            event.stopPropagation()
            const at = view.posAtCoords({
              x: event.clientX, y: event.clientY
            }) ?? view.state.selection.main.head
            void insertImages(view, files, at)
            return true
          },
          click(event) {
            const title = (event.target as HTMLElement)
              .closest<HTMLElement>("[data-wiki-title]")
              ?.dataset.wikiTitle
            if (title && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              propsRef.current.onFollowLink(title)
              return true
            }
            return false
          }
        }),
        EditorView.updateListener.of(update => {
          if (
            update.docChanged &&
            !update.transactions.some(
              tr => tr.annotation(externalChange)
            )
          ) {
            propsRef.current.onChange(
              update.state.doc.toString()
            )
          }
        }),
        EditorView.theme({
          "&": {
            fontSize: propsRef.current.fontSize + "px",
            backgroundColor: "transparent",
            color: "var(--text)"
          },
          "&.cm-focused": {
            outline: "none"
          },
          ".cm-scroller": {
            fontFamily: "inherit",
            lineHeight: "1.7",
            minHeight: "35dvh",
            // Без своей прокрутки: прокручивается всё окно заметки.
            overflow: "visible"
          },
          ".cm-content": {
            padding: "8px 0 24px",
            caretColor: "var(--accent)"
          },
          ".cm-gutters": {
            backgroundColor: "transparent",
            color: "var(--muted)",
            border: "none"
          },
          ".cm-activeLine": {
            backgroundColor: "transparent"
          },
          ".cm-activeLineGutter": {
            backgroundColor: "transparent",
            color: "var(--accent)"
          },
          ".cm-selectionBackground, &.cm-focused .cm-selectionBackground":
            {
              backgroundColor:
                "color-mix(in srgb, var(--accent) 32%, transparent)"
            },
          ".cm-cursor": { borderLeftColor: "var(--accent)" },
          ".cm-placeholder": { color: "var(--muted)" },
          ".cm-panels": {
            backgroundColor: "var(--surface)",
            color: "var(--text)",
            borderColor: "var(--border)"
          },
          ".cm-panel input, .cm-panel button": {
            backgroundColor: "var(--bg)",
            color: "var(--text)",
            border: "1px solid var(--border)",
            borderRadius: "8px",
            padding: "4px 8px"
          },
          ".cm-tooltip": {
            backgroundColor: "var(--surface)",
            color: "var(--text)",
            border: "1px solid var(--border)",
            borderRadius: "10px"
          },
          ".cm-tooltip-autocomplete ul li[aria-selected]": {
            backgroundColor: "var(--hover)",
            color: "var(--text)"
          },
          ".cm-foldPlaceholder": {
            backgroundColor: "var(--hover)",
            color: "var(--muted)",
            border: "none"
          },
          // На телефоне шрифт не мельче 16px: иначе iOS зумит
          // страницу при фокусе редактора и клавиатура прыгает.
          "@media (max-width: 800px)": {
            "&": {
              fontSize:
                `max(${propsRef.current.fontSize}px, 16px)`
            }
          }
        })
      ]
    })
  })

  if (initial.focused) view.focus()

  const handle: MarkdownEditorHandle = {
    // Вставка без фокуса: курсор запоминается в состоянии редактора,
    // так что Ctrl+V работает сразу после открытия заметки.
    insertText(text) {
      placeSnippets(view, [text], view.state.selection.main.head)
    },
    format(action) {
      const { from, to } = view.state.selection.main
      const edit = applyFormatting(
        view.state.doc.toString(),
        from,
        to,
        action
      )
      view.dispatch({
        changes: {
          from: 0,
          to: view.state.doc.length,
          insert: edit.value
        },
        selection: {
          anchor: edit.selectionStart,
          head: edit.selectionEnd
        },
        scrollIntoView: true
      })
      view.focus()
    },
    jump(offset) {
      unfoldAll(view)
      view.dispatch({
        selection: {
          anchor: Math.min(offset, view.state.doc.length)
        },
        scrollIntoView: true
      })
      view.focus()
    },
    undo() {
      undo(view)
      view.focus()
    },
    redo() {
      redo(view)
      view.focus()
    },
    search() {
      openSearchPanel(view)
    },
    focus() {
      view.focus()
    }
  }

  return {
    handle,
    syncExternal(value) {
      const before = view.state.doc.toString()
      if (before === value) return
      // Минимальные diff-куски: курсор и выделение CodeMirror
      // сдвигает сам по изменениям, внешняя правка не попадает
      // в undo-историю и не дёргает прокрутку.
      view.dispatch({
        changes: textChanges(before, value),
        annotations: [
          externalChange.of(true),
          Transaction.addToHistory.of(false)
        ]
      })
    },
    refresh() {
      view.dispatch({
        annotations: refreshDecorations.of(true)
      })
    },
    destroy() {
      view.destroy()
    }
  }
}
