import type {
  RefObject,
} from "react";

import {
  applyFormatting,
} from "../../core/editor/formatting";

import type {
  FormatAction,
} from "../../core/editor/formatting";

interface FormattingToolbarProps {
  editorRef: RefObject<HTMLTextAreaElement>;

  value: string;

  onChange: (
    value: string,
  ) => void;

  onDraw: () => void;

  onImage: () => void;
}

const BUTTONS: {
  id: FormatAction;

  label: string;

  title: string;
}[] = [
  {
    id: "bold",
    label: "B",
    title: "Жирный",
  },

  {
    id: "italic",
    label: "I",
    title: "Курсив",
  },

  {
    id: "strike",
    label: "S̶",
    title: "Зачёркнутый",
  },

  {
    id: "highlight",
    label: "🖍",
    title: "Выделить маркером",
  },

  {
    id: "heading",
    label: "H1",
    title: "Заголовок",
  },

  {
    id: "subheading",
    label: "H2",
    title: "Подзаголовок",
  },

  {
    id: "task",
    label: "☐",
    title: "Задача",
  },

  {
    id: "bullet",
    label: "•",
    title: "Список",
  },

  {
    id: "quote",
    label: "❝",
    title: "Цитата",
  },

  {
    id: "code",
    label: "</>",
    title: "Код",
  },

  {
    id: "link",
    label: "🔗",
    title: "Ссылка",
  },

  {
    id: "divider",
    label: "—",
    title: "Разделитель",
  },
];

export function FormattingToolbar({
  editorRef,
  value,
  onChange,
  onDraw,
  onImage,
}: FormattingToolbarProps) {
  function format(action: FormatAction) {
    const editor = editorRef.current;

    if (!editor) {
      return;
    }

    const edit = applyFormatting(
      value,

      editor.selectionStart,

      editor.selectionEnd,

      action,
    );

    onChange(edit.value);

    requestAnimationFrame(() => {
      const target = editorRef.current;

      if (!target) {
        return;
      }

      target.focus({
        preventScroll: true,
      });

      target.setSelectionRange(
        edit.selectionStart,

        edit.selectionEnd,
      );
    });
  }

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

          onMouseDown={event =>
            event.preventDefault()
          }

          onClick={() =>
            format(button.id)
          }
        >
          {button.label}
        </button>
      ))}

      <button
        type="button"
        title="Добавить изображение"
        aria-label="Добавить изображение"
        onClick={onImage}
      >
        🖼
      </button>

      <button
        type="button"
        title="Нарисовать"
        aria-label="Нарисовать"
        onClick={onDraw}
      >
        ✎
      </button>
    </div>
  );
}
