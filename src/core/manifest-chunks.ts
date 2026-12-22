// Манифест по частям: всё, что растёт с числом заметок, разложено
// по 16 корзинам. Неизменившаяся корзина даёт тот же ID и не отправляется.
const MAPS = ["history", "attachments", "thumbs"] as const

export const chunking = { minNotes: 500 }

type Part = {
  notes: { id: string }[]
  history: Record<string, unknown>
  attachments: Record<string, unknown>
  thumbs: Record<string, unknown>
}

const bucket = (id: string) => (parseInt(id[0], 16) || 0)
const sorted = <T>(list: [string, T][]) =>
  list.sort((a, b) => a[0].localeCompare(b[0]))

export function splitManifest(manifest: any): { root: any; parts: Part[] } {
  const { notes, history, attachments, thumbs, ...root } = manifest
  const parts: Part[] = Array.from({ length: 16 },
    () => ({ notes: [], history: {}, attachments: {}, thumbs: {} }))
  for (const note of [...notes].sort((a, b) => a.id.localeCompare(b.id))) {
    parts[bucket(note.id)].notes.push(note)
  }
  const maps = { history, attachments, thumbs }
  for (const name of MAPS) {
    for (const [id, value] of sorted(Object.entries(maps[name] ?? {}))) {
      parts[bucket(id)][name][id] = value
    }
  }
  // Версия 3: старый клиент откажется открыть, а не увидит пустоту.
  return { root: { ...root, schemaVersion: 3 }, parts }
}

export function joinManifest(root: any, parts: Part[]): any {
  const { chunks: _chunks, ...rest } = root
  return {
    ...rest,
    schemaVersion: 2,
    notes: parts.flatMap(p => p.notes),
    history: Object.assign({}, ...parts.map(p => p.history)),
    attachments: Object.assign({}, ...parts.map(p => p.attachments)),
    thumbs: Object.assign({}, ...parts.map(p => p.thumbs))
  }
}
