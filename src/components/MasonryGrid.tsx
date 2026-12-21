import { useEffect, useRef, useState, type ReactNode } from "react"

interface MasonryGridProps<T> {
  items: readonly T[]
  renderItem: (item: T) => ReactNode
  getKey: (item: T) => string
  minColWidth?: number
  gap?: number
}

/**
 * Плотная masonry-сетка в стиле Google Keep:
 * - Заполняет всю ширину экрана (5–7 колонок на широком мониторе, 2 на телефоне)
 * - Сохраняет хронологический порядок слева направо по строкам
 * - Без пустых вертикальных дыр под короткими заметками
 */
export default function MasonryGrid<T>({
  items,
  renderItem,
  getKey,
  minColWidth = 224,
  gap = 10
}: MasonryGridProps<T>) {
  const ref = useRef<HTMLDivElement>(null)
  const [cols, setCols] = useState(4)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    const update = () => {
      const w = el.clientWidth
      if (!w) return
      if (w < 380) {
        setCols(1)
      } else if (w < 600) {
        setCols(2)
      } else {
        setCols(Math.max(2, Math.floor((w + gap) / (minColWidth + gap))))
      }
    }

    update()

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update)
      ro.observe(el)
      return () => ro.disconnect()
    }
    window.addEventListener("resize", update)
    return () => window.removeEventListener("resize", update)
  }, [minColWidth, gap])

  const columns: T[][] = Array.from({ length: cols }, () => [])
  items.forEach((item, index) => {
    columns[index % cols].push(item)
  })

  return (
    <div ref={ref} className="masonry-grid" style={{ gap }}>
      {columns.map((col, colIdx) => (
        <div key={colIdx} className="masonry-col" style={{ gap }}>
          {col.map(item => (
            <div key={getKey(item)} className="masonry-item">
              {renderItem(item)}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
