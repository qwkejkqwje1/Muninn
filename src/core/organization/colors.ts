export const NOTE_COLORS = [
  {
    id: "default",
    label: "Стандартный",
    color: null,
  },

  {
    id: "coral",
    label: "Коралловый",
    color: "#ef7777",
  },

  {
    id: "peach",
    label: "Персиковый",
    color: "#f59e68",
  },

  {
    id: "sand",
    label: "Песочный",
    color: "#dbb84e",
  },

  {
    id: "mint",
    label: "Мятный",
    color: "#4cc38a",
  },

  {
    id: "teal",
    label: "Бирюзовый",
    color: "#39b9b3",
  },

  {
    id: "sky",
    label: "Небесный",
    color: "#589bec",
  },

  {
    id: "lavender",
    label: "Лавандовый",
    color: "#a78bfa",
  },

  {
    id: "pink",
    label: "Розовый",
    color: "#e783b5",
  },

  {
    id: "coffee",
    label: "Кофейный",
    color: "#a98265",
  },

  {
    id: "gray",
    label: "Графитовый",
    color: "#8b96a9",
  },
] as const;

export type NoteColorId =
  typeof NOTE_COLORS[number]["id"];

export type ColorDisplayMode =
  | "background"
  | "stripe"
  | "dot"
  | "none";

export function getNoteColor(
  id: string,
): string | null {
  return NOTE_COLORS.find(
    item => item.id === id,
  )?.color ?? null;
}
