import type { Note } from "./models"
import { getEffectiveTags } from "./organization/tags"

// Индекс не удерживает удалённые заметки. Повторный разбор тегов — только
// для новых объектов. Счётчики пересчитываются по изменившимся записям.
export class NoteIndex {
  private byId = new Map<string, Note>()
  private counts = new Map<string, number>()
  private tags = new WeakMap<Note, string[]>()
  private names: string[] = []
  private layout: Note[] = []
  update(active: Note[]) {
    const next = new Map(active.map(n => [n.id, n]))
    let dirty = false
    const adjust = (note: Note, delta: number) => {
      let tags = this.tags.get(note)
      if (!tags) {
        tags = getEffectiveTags(note)
        this.tags.set(note, tags)
      }
      for (const tag of tags) {
        const count = (this.counts.get(tag) ?? 0) + delta
        if (count > 0) this.counts.set(tag, count)
        else this.counts.delete(tag)
        dirty = true
      }
    }
    for (const [id, note] of this.byId) if (next.get(id) !== note) adjust(note, -1)
    for (const [id, note] of next) if (this.byId.get(id) !== note) adjust(note, 1)
    this.byId = next
    if (dirty) this.names = [...this.counts].sort((a, b) =>
      b[1] - a[1] || a[0].localeCompare(b[0], "ru")).map(([tag]) => tag)
    // Деревья читают только папки и явные теги. Не держим старые тела
    // заметок в модели дерева при редактировании текста.
    const same = this.layout.length === active.length && active.every((n, i) => {
      const p = this.layout[i]
      return n.id === p.id && n.folder === p.folder && n.tags.length === p.tags.length &&
        n.tags.every((tag, j) => tag === p.tags[j])
    })
    if (!same) this.layout = active.map(n => ({ ...n, body: "", title: "", images: [], files: [] }))
    return { allTagNames: this.names, layout: this.layout }
  }
}
