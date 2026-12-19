import type { Note } from "./models"
import { buildLinkIndex, isLinkable } from "./links"
import { isTemplate } from "./templates"

// Данные графа: узлы — заметки, рёбра — wiki-ссылки. Чистая
// функция без canvas; раскладка и отрисовка в компоненте Graph.

export const GRAPH_LIMIT = 2000

export interface GraphFilter {
  folder?: string
  tag?: string
  connected?: boolean
  // Показывать шаблоны (по умолчанию скрыты).
  templates?: boolean
  // Локальный граф вокруг заметки на глубину 1–2.
  root?: string
  depth?: number
}

export interface GraphNode {
  note: Note
  degree: number
}

export interface GraphData {
  nodes: GraphNode[]
  edges: [string, string][]
  // Сколько узлов было до ограничения GRAPH_LIMIT.
  total: number
}

export function graphData(
  notes: Note[],
  filter: GraphFilter = {}
): GraphData {
  let all = notes.filter(note =>
    isLinkable(note) && (filter.templates || !isTemplate(note))
  )

  // Индекс строится до фильтров: фильтр скрывает узлы, но не
  // должен перенаправлять ссылки на их тёзок из других папок.
  const { outgoing, backlinks } = buildLinkIndex(all)

  all = all.filter(note =>
    (!filter.folder || note.folder === filter.folder) &&
    (!filter.tag || note.tags.includes(filter.tag))
  )

  const visible = new Set(all.map(note => note.id))
  for (const [id, links] of outgoing) {
    for (const to of [...links]) {
      if (!visible.has(id) || !visible.has(to)) {
        links.delete(to)
        backlinks.get(to)?.delete(id)
      }
    }
  }

  const degree = (id: string) =>
    new Set([
      ...(outgoing.get(id) ?? []),
      ...(backlinks.get(id)?.keys() ?? [])
    ]).size

  if (filter.root) {
    const ids = new Set([filter.root])
    const depth = Math.max(1, Math.min(2, filter.depth ?? 1))
    for (let i = 0; i < depth; i++) {
      for (const id of [...ids]) {
        outgoing.get(id)?.forEach(to => ids.add(to))
        backlinks.get(id)?.forEach((_, from) => ids.add(from))
      }
    }
    all = all
      .filter(note => ids.has(note.id))
      // Корень первым: компонент рисует его крупнее и по центру.
      .sort((a, b) =>
        Number(b.id === filter.root) - Number(a.id === filter.root)
      )
  }

  if (filter.connected) {
    all = all.filter(note => degree(note.id) > 0)
  }

  const nodes = all
    .slice(0, GRAPH_LIMIT)
    .map(note => ({ note, degree: degree(note.id) }))
  const ids = new Set(nodes.map(node => node.note.id))
  const edges: [string, string][] = []

  for (const node of nodes) {
    for (const to of outgoing.get(node.note.id) ?? []) {
      if (ids.has(to)) edges.push([node.note.id, to])
    }
  }

  return { nodes, edges, total: all.length }
}
