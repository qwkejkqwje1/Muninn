import type { Note } from "./models"

// 1.0.15: patch — трансформ по id поверх текущего списка, а не
// запись устаревшего снимка заметки целиком. Чужая правка,
// приехавшая pull-ом после того, как снимок взяли (undo в тосте,
// kanban, назначение раздела), не затирается: меняются только
// поля из update. Отсутствующая заметка не воскресает вставкой.
export function patchNoteById(
  notes: Note[],
  id: string,
  update: Partial<Note> | ((current: Note) => Partial<Note>),
  now: number = Date.now()
): Note[] {
  if (!notes.some(n => n.id === id)) return notes
  return notes.map(n => {
    if (n.id !== id) return n
    const fields = typeof update === "function" ? update(n) : update
    // updated бампится при любом пользовательском изменении,
    // включая метаданные: дата в диалоге конфликта не врёт.
    return { ...n, ...fields, updated: fields.updated ?? now }
  })
}
