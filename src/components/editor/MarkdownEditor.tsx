import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject
} from "react"

import type { ImageData, Note } from "../../core/models"
import {
  applyFormatting,
  type FormatAction
} from "../../core/editor/formatting"
import type { MountedEditor } from "./cm"

// Редактор заметки: CodeMirror 6 грузится ленивым чанком, до
// загрузки и при ошибке работает textarea с тем же черновиком —
// текст не теряется ни при каком сбое редактора.

export interface MarkdownEditorHandle {
  // Вставить блок текста в позицию курсора (или в конец).
  insertText: (text: string) => void
  format: (action: FormatAction) => void
  jump: (offset: number) => void
  undo: () => void
  redo: () => void
  search: () => void
  focus: () => void
}

export interface MarkdownEditorProps {
  value: string
  onChange: (value: string) => void
  // Заголовки для автодополнения [[...]] и подсветки ссылок:
  // нормализованный заголовок → заметки (дубли по updated).
  titles: Map<string, Note[]>
  onFollowLink: (title: string) => void
  lineNumbers: boolean
  fontSize: number
  handleRef: MutableRefObject<MarkdownEditorHandle | null>
  // Ctrl+V / перетаскивание картинок: Editor обрабатывает файлы и
  // возвращает Markdown-вставки, которые встают в позицию курсора.
  onImageFiles?: (files: File[]) => Promise<string[]>
  // Вложения заметки для инлайн-превью ![...](muninn-img:<id>) прямо в редакторе.
  images?: ImageData[]
  onOpenImage?: (index: number) => void
}

export function MarkdownEditor(props: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const mountedRef = useRef<MountedEditor | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const [status, setStatus] =
    useState<"loading" | "ready" | "error">("loading")

  useEffect(() => {
    let cancelled = false
    const area = areaRef.current
    const host = hostRef.current
    if (!area || !host) return

    // Пока CodeMirror не загрузился (или если он упал), панель
    // форматирования работает с textarea тем же applyFormatting.
    propsRef.current.handleRef.current = {
      insertText(text) {
        const at = area.selectionStart ?? area.value.length
        const before = area.value.slice(0, at)
        const lead = before.trim() && !before.endsWith("\n") ? "\n" : ""
        const edit = before + lead + text + "\n" + area.value.slice(at)
        propsRef.current.onChange(edit)
      },
      format(action) {
        const edit = applyFormatting(
          area.value,
          area.selectionStart,
          area.selectionEnd,
          action
        )
        propsRef.current.onChange(edit.value)
        requestAnimationFrame(() => {
          area.focus({ preventScroll: true })
          area.setSelectionRange(
            edit.selectionStart,
            edit.selectionEnd
          )
        })
      },
      jump(offset) {
        area.focus()
        area.setSelectionRange(offset, offset)
      },
      undo() {
        area.focus()
        document.execCommand("undo")
      },
      redo() {
        area.focus()
        document.execCommand("redo")
      },
      search() {
        area.focus()
      },
      focus() {
        area.focus()
      }
    }

    import("./cm")
      .then(({ mount }) => {
        if (cancelled) return
        const mounted = mount(host, propsRef, {
          value: propsRef.current.value,
          selectionStart: area.selectionStart,
          selectionEnd: area.selectionEnd,
          focused: document.activeElement === area
        })
        mountedRef.current = mounted
        propsRef.current.handleRef.current = mounted.handle
        setStatus("ready")
      })
      .catch(() => {
        if (cancelled) return
        host.replaceChildren()
        setStatus("error")
      })

    return () => {
      cancelled = true
      mountedRef.current?.destroy()
      mountedRef.current = null
      propsRef.current.handleRef.current = null
    }
    // Монтирование одно на открытие редактора: value дальше
    // синхронизируется эффектом ниже, titles — refresh.
  }, [])

  // Внешние изменения черновика (не ввод в CodeMirror) подтягиваем
  // в документ, не дёргая курсор без необходимости.
  useEffect(() => {
    if (status === "ready") {
      mountedRef.current?.syncExternal(props.value)
    }
  }, [props.value, status])

  // Заголовки или вложения изменились — перерисовать декорации.
  useEffect(() => {
    if (status === "ready") {
      mountedRef.current?.refresh()
    }
  }, [props.titles, props.images, status])

  return (
    <div className="markdown-editor">
      {status === "error" && (
        <small className="muted">
          Резервный редактор: CodeMirror недоступен, текст и
          автосохранение работают как раньше.
        </small>
      )}
      <textarea
        ref={areaRef}
        hidden={status === "ready"}
        className="editor-body"
        aria-label="Текст заметки"
        maxLength={1000000}
        placeholder={
          "# Новая заметка\n\n" +
          "Начните писать…\n\n" +
          "- [ ] Новая задача\n" +
          "- [x] Выполненная задача"
        }
        value={props.value}
        spellCheck={false}
        onChange={e => props.onChange(e.target.value)}
        onDrop={e => {
          // Резервный редактор: картинка встаёт в текст в позицию
          // курсора, как в CodeMirror, а не открывается браузером.
          const files = [...e.dataTransfer.files]
            .filter(f => f.type.startsWith("image/"))
          if (!files.length || !propsRef.current.onImageFiles) return
          e.preventDefault()
          e.stopPropagation()
          void propsRef.current.onImageFiles(files).then(snippets => {
            if (snippets.length) {
              propsRef.current.handleRef.current
                ?.insertText(snippets.join("\n\n"))
            }
          })
        }}
      />
      <div ref={hostRef} hidden={status !== "ready"} />
    </div>
  )
}
