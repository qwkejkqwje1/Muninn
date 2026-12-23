export interface FolderNode {
  name: string;

  path: string;

  directCount: number;

  totalCount: number;

  children: FolderNode[];
}

export function normalizeFolder(
  path: string,
): string {
  const parts = path
    .normalize("NFC")
    .replace(/\\/g, "/")
    .split("/")
    .map(part => part.trim())
    .filter(Boolean);

  if (parts.length > 12) {
    throw new Error(
      "Слишком большая вложенность папок.",
    );
  }

  for (const part of parts) {
    if (
      part === "." ||
      part === ".." ||
      part.length > 100 ||
      /[\u0000-\u001f]/.test(part)
    ) {
      throw new Error(
        "Некорректное название папки.",
      );
    }
  }

  return parts.join("/");
}

// Для чтения уже сохранённых данных: никогда не бросает ошибку.
export function safeFolder(path: string): string {
  return path
    .normalize("NFC")
    .replace(/\\/g, "/")
    .replace(/[\u0000-\u001f]/g, "")
    .split("/")
    .map(part => part.trim().slice(0, 100).trim())
    .filter(part => part && part !== "." && part !== "..")
    .slice(0, 12)
    .join("/");
}

export function belongsToFolder(
  noteFolder: string,
  selectedFolder: string,
  recursive = true,
): boolean {
  const current = safeFolder(noteFolder);
  const selected = safeFolder(selectedFolder);

  if (!selected) {
    return current === "";
  }

  return (
    current === selected ||
    (
      recursive &&
      current.startsWith(`${selected}/`)
    )
  );
}

export function buildFolderTree(
  notes: {
    folder: string;
    deleted: boolean;
  }[],
): FolderNode[] {
  const roots: FolderNode[] = [];

  for (const note of notes) {
    if (note.deleted || !note.folder) {
      continue;
    }

    const normalized =
      normalizeFolder(note.folder);

    if (!normalized) {
      continue;
    }

    const parts = normalized.split("/");

    let children = roots;
    let path = "";

    for (
      let index = 0;
      index < parts.length;
      index++
    ) {
      const name = parts[index];

      path = path
        ? `${path}/${name}`
        : name;

      let node = children.find(
        child => child.name === name,
      );

      if (!node) {
        node = {
          name,
          path,
          directCount: 0,
          totalCount: 0,
          children: [],
        };

        children.push(node);
      }

      node.totalCount++;

      if (index === parts.length - 1) {
        node.directCount++;
      }

      children = node.children;
    }
  }

  function sort(nodes: FolderNode[]) {
    nodes.sort((a, b) =>
      a.name.localeCompare(b.name, "ru"),
    );

    for (const node of nodes) {
      sort(node.children);
    }
  }

  sort(roots);

  return roots;
}

export function renameFolder<
  T extends {
    folder: string;
  },
>(
  notes: T[],
  oldFolder: string,
  newFolder: string,
): T[] {
  const oldPath = normalizeFolder(oldFolder);
  const newPath = normalizeFolder(newFolder);

  if (!oldPath || !newPath) {
    throw new Error(
      "Укажите название папки.",
    );
  }

  if (oldPath === newPath) {
    return notes;
  }

  if (newPath.startsWith(`${oldPath}/`)) {
    throw new Error(
      "Нельзя переместить папку внутрь себя.",
    );
  }

  return notes.map(note => {
    const current = normalizeFolder(note.folder);

    if (
      current !== oldPath &&
      !current.startsWith(`${oldPath}/`)
    ) {
      return note;
    }

    const suffix = current.slice(
      oldPath.length,
    );

    return {
      ...note,

      folder: normalizeFolder(
        newPath + suffix,
      ),
    };
  });
}

export function moveSelectedNotes<
  T extends {
    id: string;
    folder: string;
  },
>(
  notes: T[],
  selectedIds: Set<string>,
  folder: string,
): T[] {
  const target = normalizeFolder(folder);

  return notes.map(note =>
    selectedIds.has(note.id)
      ? {
          ...note,
          folder: target,
        }
      : note,
  );
}
