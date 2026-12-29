import type { MutableRefObject } from "react"
import { Redo2, Search, Undo2 } from "lucide-react"

import type { FormatAction } from "../../core/editor/formatting"
import type { MarkdownEditorHandle } from "./MarkdownEditor"

// Панель форматирования работает через handle редактора: одинаково
// с CodeMirror и с резервной textarea, выделение не теряется —
// onMouseDown preventDefault не даёт кнопкам украсть фокус, что
// особенно важно на телефоне с открытой клавиатурой.

interface FormattingToolbarProps {
  handleRef: MutableRefObject<MarkdownEditorHandle | null>
  onDraw: () => void
  onImage: () => void
  // Лимит картинок исчерпан: рисовать и добавлять некуда, кнопки
  // честно выключены с подсказкой вместо потери рисунка при сохранении.
  imagesFull?: boolean
}

const BUTTONS: {
  id: FormatAction
  label: string
  title: string
}[] = [
  { id: "bold", label: "B", title: "Жирный" },
  { id: "italic", label: "I", title: "Курсив" },
  { id: "strike", label: "S̶", title: "Зачёркнутый" },
  { id: "highlight", label: "🖍", title: "Выделить маркером" },
  { id: "heading", label: "H1", title: "Заголовок" },
  { id: "subheading", label: "H2", title: "Подзаголовок" },
  { id: "task", label: "☐", title: "Задача" },
  { id: "bullet", label: "•", title: "Список" },
  { id: "quote", label: "❝", title: "Цитата" },
  { id: "code", label: "</>", title: "Код" },
  { id: "link", label: "🔗", title: "Ссылка" },
  { id: "divider", label: "—", title: "Разделитель" }
]

export function FormattingToolbar({
  handleRef,
  onDraw,
  onImage,
  imagesFull = false
}: FormattingToolbarProps) {
  return (
    <div
      className="formatting-toolbar"
      role="toolbar"
      aria-label="Форматирование"
    >
      {BUTTONS.map(button => (
        <button
          key={button.id}
          type="button"
          title={button.title}
          aria-label={button.title}
          onMouseDown={event => event.preventDefault()}
          onClick={() => handleRef.current?.format(button.id)}
        >
          {button.label}
        </button>
      ))}

      <button
        type="button"
        title="Отменить (Ctrl+Z)"
        aria-label="Отменить"
        onMouseDown={event => event.preventDefault()}
        onClick={() => handleRef.current?.undo()}
      >
        <Undo2 size={16} />
      </button>

      <button
        type="button"
        title="Повторить (Ctrl+Shift+Z)"
        aria-label="Повторить"
        onMouseDown={event => event.preventDefault()}
        onClick={() => handleRef.current?.redo()}
      >
        <Redo2 size={16} />
      </button>

      <button
        type="button"
        title="Найти в заметке (Ctrl+F)"
        aria-label="Найти в заметке"
        onMouseDown={event => event.preventDefault()}
        onClick={() => handleRef.current?.search()}
      >
        <Search size={16} />
      </button>

      <button
        type="button"
        title={imagesFull
          ? "Не более 10 изображений в заметке"
          : "Добавить изображение"}
        aria-label="Добавить изображение"
        disabled={imagesFull}
        onClick={onImage}
      >
        🖼
      </button>

      <button
        type="button"
        title={imagesFull
          ? "Не более 10 изображений в заметке: удалите лишнее, чтобы рисовать"
          : "Нарисовать"}
        aria-label="Нарисовать"
        disabled={imagesFull}
        onClick={onDraw}
      >
        ✎
      </button>
    </div>
  )
}
