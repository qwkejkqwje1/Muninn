export type FormatAction =
  | "bold"
  | "italic"
  | "strike"
  | "highlight"
  | "code"
  | "heading"
  | "subheading"
  | "task"
  | "bullet"
  | "quote"
  | "link"
  | "divider";

export interface TextEdit {
  value: string;

  selectionStart: number;

  selectionEnd: number;
}

function clamp(
  value: number,
  maximum: number,
): number {
  return Math.max(
    0,
    Math.min(maximum, value),
  );
}

export function applyFormatting(
  text: string,

  start: number,

  end: number,

  action: FormatAction,
): TextEdit {
  const from = clamp(
    Math.min(start, end),
    text.length,
  );

  const to = clamp(
    Math.max(start, end),
    text.length,
  );

  const selected = text.slice(from, to);

  const before = text.slice(0, from);
  const after = text.slice(to);

  function wrap(
    open: string,

    close = open,

    fallback = "Текст",
  ): TextEdit {
    if (
      before.endsWith(open) &&
      after.startsWith(close)
    ) {
      const nextBefore =
        before.slice(0, -open.length);

      return {
        value:
          nextBefore +
          selected +
          after.slice(close.length),

        selectionStart:
          nextBefore.length,

        selectionEnd:
          nextBefore.length +
          selected.length,
      };
    }

    const content = selected || fallback;

    return {
      value:
        before +
        open +
        content +
        close +
        after,

      selectionStart:
        from + open.length,

      selectionEnd:
        from +
        open.length +
        content.length,
    };
  }

  function prefixLines(
    prefix: string,
  ): TextEdit {
    const previousBreak =
      text.lastIndexOf(
        "\n",
        Math.max(0, from - 1),
      );

    const lineStart =
      from === 0
        ? 0
        : previousBreak + 1;

    const lastSelectedIndex =
      to > from ? to - 1 : to;

    const lineBreak =
      text.indexOf("\n", lastSelectedIndex);

    const lineEnd =
      lineBreak === -1
        ? text.length
        : lineBreak;

    const block = text.slice(
      lineStart,
      lineEnd,
    );

    const lines = block.split("\n");

    const alreadyFormatted =
      lines.every(line =>
        line.startsWith(prefix),
      );

    const replacement = lines
      .map(line =>
        alreadyFormatted
          ? line.slice(prefix.length)
          : prefix + line,
      )
      .join("\n");

    return {
      value:
        text.slice(0, lineStart) +
        replacement +
        text.slice(lineEnd),

      selectionStart: lineStart,

      selectionEnd:
        lineStart + replacement.length,
    };
  }

  switch (action) {
    case "bold":
      return wrap("**");

    case "italic":
      return wrap("*");

    case "strike":
      return wrap("~~");

    case "highlight":
      return wrap("==");

    case "code":
      return wrap("`");

    case "heading":
      return prefixLines("# ");

    case "subheading":
      return prefixLines("## ");

    case "task":
      return prefixLines("- [ ] ");

    case "bullet":
      return prefixLines("- ");

    case "quote":
      return prefixLines("> ");

    case "link":
      return wrap(
        "[",
        "](https://)",
        "Название ссылки",
      );

    case "divider": {
      const divider = "\n\n---\n\n";

      return {
        value:
          before + divider + after,

        selectionStart:
          from + divider.length,

        selectionEnd:
          from + divider.length,
      };
    }
  }
}
