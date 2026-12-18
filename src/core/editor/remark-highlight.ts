interface MarkdownNode {
  type: string;

  value?: string;

  data?: {
    hName?: string;

    hProperties?: Record<
      string,
      unknown
    >;
  };

  children?: MarkdownNode[];
}

const HIGHLIGHT_PATTERN =
  /==(?:\{(red|green|yellow|blue|purple|orange|pink)\})?([^=\n]+)==/g;

const EXCLUDED = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "image",
]);

export function remarkHighlight() {
  return (tree: MarkdownNode) => {
    function walk(parent: MarkdownNode) {
      if (
        !parent.children ||
        EXCLUDED.has(parent.type)
      ) {
        return;
      }

      const output: MarkdownNode[] = [];

      for (const child of parent.children) {
        if (
          child.type !== "text" ||
          !child.value
        ) {
          walk(child);
          output.push(child);

          continue;
        }

        const text = child.value;

        let cursor = 0;

        for (
          const match of text.matchAll(
            HIGHLIGHT_PATTERN,
          )
        ) {
          const index = match.index ?? 0;

          if (index > cursor) {
            output.push({
              type: "text",

              value: text.slice(
                cursor,
                index,
              ),
            });
          }

          const color = match[1] || "yellow";

          output.push({
            type: "muninnHighlight",

            data: {
              hName: "mark",

              hProperties: {
                className: [
                  "muninn-mark",
                  `muninn-mark-${color}`,
                ],
              },
            },

            children: [
              {
                type: "text",
                value: match[2],
              },
            ],
          });

          cursor = index + match[0].length;
        }

        if (cursor < text.length) {
          output.push({
            type: "text",

            value: text.slice(cursor),
          });
        }
      }

      parent.children = output;
    }

    walk(tree);
  };
}
