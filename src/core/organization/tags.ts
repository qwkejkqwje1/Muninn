import {
  fromMarkdown,
} from "mdast-util-from-markdown";

import {
  gfmFromMarkdown,
} from "mdast-util-gfm";

import {
  gfm,
} from "micromark-extension-gfm";

export interface TagDefinition {
  id: string;

  name: string;

  color: string;

  pinned: boolean;

  createdAt: number;
}

export interface TagStat {
  name: string;

  count: number;
}

interface MarkdownNode {
  type: string;
  value?: string;

  children?: MarkdownNode[];

  position?: {
    start: {
      offset?: number;
    };
  };
}

const TAG_PATTERN =
  /(^|[\s([{"'«])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;

const HEX_PATTERN =
  /^(?:[a-fA-F0-9]{3}|[a-fA-F0-9]{4}|[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/;

const EXCLUDED_NODES = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "definition",
]);

export function normalizeTag(
  source: string,
): string {
  return source
    .normalize("NFC")
    .trim()
    .replace(/^#+/, "")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/")
    .toLowerCase();
}

export function isValidTag(
  source: string,
): boolean {
  const tag = normalizeTag(source);

  if (!tag || tag.length > 80) {
    return false;
  }

  if (tag.split("/").length > 10) {
    return false;
  }

  return (
    /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u
      .test(tag)
  );
}

function readTagsFromText(
  text: string,
): string[] {
  const result = new Set<string>();

  for (
    const match of text.matchAll(TAG_PATTERN)
  ) {
    const raw = match[2];

    if (!raw || HEX_PATTERN.test(raw)) {
      continue;
    }

    const tag = normalizeTag(raw);

    if (isValidTag(tag)) {
      result.add(tag);
    }
  }

  return [...result];
}

export function extractHashtags(
  markdown: string,
): string[] {
  const ast = fromMarkdown(markdown, {
    extensions: [gfm()],

    mdastExtensions: [
      gfmFromMarkdown(),
    ],
  });

  const result = new Set<string>();

  function visit(node: MarkdownNode) {
    if (EXCLUDED_NODES.has(node.type)) {
      return;
    }

    if (
      node.type === "text" &&
      node.value
    ) {
      for (
        const tag of readTagsFromText(
          node.value,
        )
      ) {
        result.add(tag);
      }
    }

    if (node.children) {
      for (const child of node.children) {
        visit(child);
      }
    }
  }

  visit(ast as MarkdownNode);

  return [...result];
}

const hashtagCache = new Map<string, string[]>();

function cachedHashtags(markdown: string): string[] {
  // «&» оставлен ради HTML-сущности &num;, которая тоже даёт «#».
  if (!/[#&]/.test(markdown)) return [];
  const cached = hashtagCache.get(markdown);
  if (cached) return cached;
  const tags = extractHashtags(markdown);
  if (hashtagCache.size >= 20000) hashtagCache.clear();
  hashtagCache.set(markdown, tags);
  return tags;
}

export function getEffectiveTags(
  note: {
    title: string;
    body: string;
    tags: string[];
  },
): string[] {
  const tags = [
    ...note.tags,

    ...cachedHashtags(note.title),

    ...cachedHashtags(note.body),
  ];

  return [
    ...new Set(
      tags
        .map(normalizeTag)
        .filter(isValidTag),
    ),
  ];
}

export function tagMatches(
  value: string,
  filter: string,
  includeChildren = true,
): boolean {
  const tag = normalizeTag(value);
  const target = normalizeTag(filter);

  if (tag === target) {
    return true;
  }

  return (
    includeChildren &&
    tag.startsWith(`${target}/`)
  );
}

export function collectTagStatistics(
  notes: {
    title: string;
    body: string;
    tags: string[];
    deleted: boolean;
  }[],
): TagStat[] {
  const counts = new Map<string, number>();

  for (const note of notes) {
    if (note.deleted) {
      continue;
    }

    for (const tag of getEffectiveTags(note)) {
      counts.set(
        tag,
        (counts.get(tag) ?? 0) + 1,
      );
    }
  }

  return [...counts.entries()]
    .map(([name, count]) => ({
      name,
      count,
    }))
    .sort((a, b) =>
      b.count - a.count ||
      a.name.localeCompare(b.name, "ru"),
    );
}

export function createTag(
  name: string,
  color = "#64748b",
): TagDefinition {
  const normalized = normalizeTag(name);

  if (!isValidTag(normalized)) {
    throw new Error(
      "Некорректное название тега.",
    );
  }

  if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw new Error(
      "Некорректный цвет тега.",
    );
  }

  return {
    id: crypto.randomUUID(),

    name: normalized,

    color,

    pinned: false,

    createdAt: Date.now(),
  };
}
