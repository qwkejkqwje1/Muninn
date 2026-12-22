import {
  getEffectiveTags,
  tagMatches,
} from "./tags";

import {
  belongsToFolder,
} from "./folders";

export interface FilterableNote {
  id: string;

  title: string;
  body: string;

  folder: string;
  tags: string[];

  color: string;

  images: unknown[];

  archived: boolean;
  deleted: boolean;
  pinned: boolean;
}

export interface NoteFilter {
  query?: string;

  folder?: string;

  tags?: string[];

  excludedTags?: string[];

  tagMode?: "all" | "any";

  colors?: string[];

  hasImages?: boolean;

  hasLinks?: boolean;

  hasOpenTasks?: boolean;

  pinned?: boolean;

  archived?: boolean;

  untagged?: boolean;
}

export interface NoteAnalysis {
  hasLinks: (
    note: FilterableNote,
  ) => boolean;

  hasOpenTasks: (
    note: FilterableNote,
  ) => boolean;
}

export function matchesFilter(
  note: FilterableNote,

  filter: NoteFilter,

  analysis: NoteAnalysis,
): boolean {
  if (note.deleted) {
    return false;
  }

  if (
    filter.archived !== undefined &&
    note.archived !== filter.archived
  ) {
    return false;
  }

  if (
    filter.pinned !== undefined &&
    note.pinned !== filter.pinned
  ) {
    return false;
  }

  if (filter.query?.trim()) {
    const haystack =
      `${note.title}\n${note.body}\n${((note as { images?: { ocr?: string }[] }).images ?? []).map(i => i.ocr ?? "").join("\n")}`
        .normalize("NFC")
        .toLowerCase();

    const query = filter.query
      .normalize("NFC")
      .toLowerCase()
      .trim();

    if (!haystack.includes(query)) {
      return false;
    }
  }

  if (
    filter.folder !== undefined &&
    !belongsToFolder(
      note.folder,
      filter.folder,
      true,
    )
  ) {
    return false;
  }

  const needsTags = Boolean(
    filter.tags?.length ||
    filter.excludedTags?.length ||
    filter.untagged !== undefined,
  );

  const tags = needsTags
    ? getEffectiveTags(note)
    : [];

  if (
    filter.untagged !== undefined &&
    (tags.length === 0) !== filter.untagged
  ) {
    return false;
  }

  if (filter.tags?.length) {
    const matches = filter.tags.map(tag =>
      tags.some(current =>
        tagMatches(current, tag),
      ),
    );

    const pass =
      filter.tagMode === "any"
        ? matches.some(Boolean)
        : matches.every(Boolean);

    if (!pass) {
      return false;
    }
  }

  if (
    filter.excludedTags?.some(tag =>
      tags.some(current =>
        tagMatches(current, tag),
      ),
    )
  ) {
    return false;
  }

  if (
    filter.colors?.length &&
    !filter.colors.includes(note.color)
  ) {
    return false;
  }

  if (
    filter.hasImages !== undefined &&
    (note.images.length > 0) !==
      filter.hasImages
  ) {
    return false;
  }

  if (
    filter.hasLinks !== undefined &&
    analysis.hasLinks(note) !==
      filter.hasLinks
  ) {
    return false;
  }

  if (
    filter.hasOpenTasks !== undefined &&
    analysis.hasOpenTasks(note) !==
      filter.hasOpenTasks
  ) {
    return false;
  }

  return true;
}

export const SMART_FOLDERS: {
  id: string;

  name: string;

  filter: NoteFilter;
}[] = [
  {
    id: "inbox",
    name: "Входящие",

    filter: {
      folder: "",
      archived: false,
    },
  },

  {
    id: "images",
    name: "Все изображения",

    filter: {
      hasImages: true,
      archived: false,
    },
  },

  {
    id: "links",
    name: "Все ссылки",

    filter: {
      hasLinks: true,
      archived: false,
    },
  },

  {
    id: "untagged",
    name: "Без тегов",

    filter: {
      untagged: true,
      archived: false,
    },
  },

  {
    id: "open-tasks",
    name: "Незавершённые задачи",

    filter: {
      hasOpenTasks: true,
      archived: false,
    },
  },

  {
    id: "important",
    name: "Важное",

    filter: {
      tags: ["важное"],
      archived: false,
    },
  },
];
