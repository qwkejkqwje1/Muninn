import {
  useState,
} from "react";

import type {
  FolderNode,
} from "../../core/organization/folders";

interface FolderTreeProps {
  nodes: FolderNode[];

  selected: string | null;

  onSelect: (
    folder: string,
  ) => void;

  onMoveNotes?: (
    ids: string[],
    folder: string,
  ) => void;
}

export function FolderTree({
  nodes,
  selected,
  onSelect,
  onMoveNotes,
}: FolderTreeProps) {
  const [expanded, setExpanded] =
    useState<Set<string>>(
      () => new Set(),
    );

  function toggle(path: string) {
    setExpanded(previous => {
      const next = new Set(previous);

      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  }

  function renderNode(node: FolderNode) {
    const isOpen = expanded.has(node.path);

    return (
      <li key={node.path}>
        <div
          className="folder-row"

          data-selected={
            selected === node.path
          }

          onDragOver={event => {
            if (
              onMoveNotes &&
              event.dataTransfer.types.includes(
                "application/x-muninn-notes",
              )
            ) {
              event.preventDefault();
            }
          }}

          onDrop={event => {
            if (!onMoveNotes) {
              return;
            }

            const raw =
              event.dataTransfer.getData(
                "application/x-muninn-notes",
              );

            if (!raw) {
              return;
            }

            event.preventDefault();
            event.stopPropagation();

            try {
              const ids: unknown =
                JSON.parse(raw);

              if (
                Array.isArray(ids) &&
                ids.length <= 10000 &&
                ids.every(
                  id =>
                    typeof id === "string" &&
                    id.length <= 128,
                )
              ) {
                onMoveNotes(ids, node.path);
              }
            } catch {
              return;
            }
          }}
        >
          {node.children.length > 0 ? (
            <button
              type="button"
              onClick={() => toggle(node.path)}
              aria-expanded={isOpen}
            >
              {isOpen ? "▾" : "▸"}
            </button>
          ) : (
            <span className="folder-spacer" />
          )}

          <button
            type="button"
            className="folder-name"
            onClick={() =>
              onSelect(node.path)
            }
          >
            📁 {node.name}
          </button>

          <span className="folder-count">
            {node.totalCount}
          </span>
        </div>

        {isOpen &&
          node.children.length > 0 && (
          <ul>
            {node.children.map(renderNode)}
          </ul>
        )}
      </li>
    );
  }

  return (
    <nav aria-label="Папки">
      <ul className="folder-tree">
        {nodes.map(renderNode)}
      </ul>
    </nav>
  );
}
