import {
  useCallback,
  useState,
} from "react";

export function useNoteSelection() {
  const [selected, setSelected] =
    useState<Set<string>>(
      () => new Set(),
    );

  const [anchor, setAnchor] =
    useState<string | null>(null);

  const toggle = useCallback(
    (id: string) => {
      setSelected(previous => {
        const next = new Set(previous);

        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }

        return next;
      });

      setAnchor(id);
    },
    [],
  );

  const clear = useCallback(() => {
    setSelected(new Set());
    setAnchor(null);
  }, []);

  const selectAll = useCallback(
    (ids: string[]) => {
      setSelected(new Set(ids));

      setAnchor(
        ids.length ? ids[0] : null,
      );
    },
    [],
  );

  const selectRange = useCallback(
    (
      orderedIds: string[],
      targetId: string,
    ) => {
      if (!anchor) {
        setSelected(new Set([targetId]));
        setAnchor(targetId);

        return;
      }

      const start = orderedIds.indexOf(anchor);
      const end = orderedIds.indexOf(targetId);

      if (start < 0 || end < 0) {
        return;
      }

      const range = orderedIds.slice(
        Math.min(start, end),

        Math.max(start, end) + 1,
      );

      setSelected(previous =>
        new Set([
          ...previous,
          ...range,
        ]),
      );
    },
    [anchor],
  );

  return {
    selected,

    count: selected.size,

    active: selected.size > 0,

    toggle,
    clear,
    selectAll,
    selectRange,
  };
}

export function updateSelectedNotes<
  T extends {
    id: string;
  },
>(
  notes: T[],

  selected: Set<string>,

  update: (
    note: T,
  ) => T,
): T[] {
  return notes.map(note =>
    selected.has(note.id)
      ? update(note)
      : note,
  );
}
