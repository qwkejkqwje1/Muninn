import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from "react"

/** Списки до этого размера рендерятся целиком, без виртуализации. */
export const MASONRY_SMALL = 40

/** Запас сверху/снизу от видимой области, px. */
const OVERSCAN = 1200
/** Шаг квантования окна: скролл мельче шага не перерисовывает список. */
const WINDOW_STEP = 400
/** Предел кэша высот: ~1793 заметки × несколько ширин/режимов. */
const HEIGHT_CACHE_LIMIT = 10000

interface MasonryGridProps<T> {
  items: readonly T[]
  renderItem: (item: T) => ReactNode
  getKey: (item: T) => string
  minColWidth?: number
  gap?: number
  /** Одна колонка на всю ширину (лента, список строк). */
  single?: boolean
  className?: string
  itemClassName?: string
  /** Высота ещё не измеренной карточки, px. */
  estimateHeight?: number
  /**
   * Область кэша высот: одна заметка в сетке, ленте и строках имеет
   * разную высоту при близкой ширине, кэши не должны смешиваться.
   */
  cacheScope?: string
}

// --- Чистая логика окна и колонок (покрыта юнит-тестами) ---------------

export function columnCountForWidth(
  width: number,
  minColWidth: number,
  gap: number,
  single = false
): number {
  if (single || width < 380) return 1
  if (width < 600) return 2
  return Math.max(2, Math.floor((width + gap) / (minColWidth + gap)))
}

/** Round-robin по колонкам: хронологический порядок слева направо. */
export function distributeColumns<T>(items: readonly T[], cols: number): T[][] {
  const columns: T[][] = Array.from({ length: Math.max(1, cols) }, () => [])
  items.forEach((item, index) => {
    columns[index % columns.length].push(item)
  })
  return columns
}

export interface VirtualWindow {
  top: number
  bottom: number
}

/**
 * Окно рендера в координатах сетки: видимая область плюс overscan,
 * границы округлены наружу до шага, чтобы мелкие движения скролла
 * не вызывали перерисовку.
 */
export function quantizeWindow(
  viewTop: number,
  viewHeight: number,
  overscan = OVERSCAN,
  step = WINDOW_STEP
): VirtualWindow {
  return {
    top: Math.floor((viewTop - overscan) / step) * step,
    bottom: Math.ceil((viewTop + viewHeight + overscan) / step) * step
  }
}

export interface ColumnSlice {
  /** Индексы [start, end) внутри колонки, которые рендерим. */
  start: number
  end: number
  /** Высота спейсера сверху: суммарная высота скрытых карточек и зазоров. */
  topSpacer: number
  bottomSpacer: number
  totalHeight: number
}

/**
 * Какие карточки колонки попадают в окно и какими спейсерами заменить
 * остальные, чтобы общая высота колонки не менялась. Карточка i стоит
 * на offset(i) = сумма высот до неё + gap*i, в рендере у каждой, кроме
 * последней в списке, marginBottom = gap.
 */
export function sliceColumn(
  heights: readonly number[],
  gap: number,
  winTop: number,
  winBottom: number
): ColumnSlice {
  const n = heights.length
  if (!n) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0 }
  }
  const offsets = new Array<number>(n)
  let acc = 0
  for (let i = 0; i < n; i++) {
    offsets[i] = acc
    acc += heights[i] + gap
  }
  const totalHeight = acc - gap

  // Первая карточка, чей низ ниже верхней границы окна.
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] + heights[mid] > winTop) hi = mid
    else lo = mid + 1
  }
  const start = lo
  // Первая карточка, чей верх не выше нижней границы окна.
  lo = start
  hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] >= winBottom) hi = mid
    else lo = mid + 1
  }
  const end = lo

  return {
    start,
    end,
    topSpacer: start < n ? offsets[start] : totalHeight,
    bottomSpacer: end < n ? totalHeight - offsets[end] : 0,
    totalHeight
  }
}

// --- Кэш измеренных высот ----------------------------------------------
// Модульный, переживает remount списка: возврат из заметки/раздела на
// то же место опирается на него, иначе спейсеры по оценке промахнутся
// мимо сохранённого scrollTop. Ключ — область + ширина колонки
// (округлённая, чтобы ресайз на пару px не сносил кэш) + id заметки.

const heightCache = new Map<string, number>()

export function widthBucket(colWidth: number): number {
  return Math.round(colWidth / 16) * 16
}

export function heightCacheKey(
  scope: string,
  colWidth: number,
  id: string
): string {
  return `${scope}|${widthBucket(colWidth)}|${id}`
}

export function getCachedHeight(
  scope: string,
  colWidth: number,
  id: string
): number | undefined {
  return heightCache.get(heightCacheKey(scope, colWidth, id))
}

export function setCachedHeight(
  scope: string,
  colWidth: number,
  id: string,
  height: number
): void {
  const key = heightCacheKey(scope, colWidth, id)
  // Перестановка в конец: вытесняем давно не использовавшиеся.
  heightCache.delete(key)
  heightCache.set(key, height)
  while (heightCache.size > HEIGHT_CACHE_LIMIT) {
    const oldest = heightCache.keys().next().value
    if (oldest === undefined) break
    heightCache.delete(oldest)
  }
}

export function clearHeightCache(): void {
  heightCache.clear()
}

/** Ближайший прокручиваемый предок; null — прокручивается окно. */
function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let node = el.parentElement
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return node
    }
    node = node.parentElement
  }
  return null
}

/**
 * Плотная masonry-сетка в стиле Google Keep с виртуализацией:
 * - колонки round-robin, хронологический порядок слева направо;
 * - в DOM только окно вокруг видимой области (+ overscan), остальные
 *   карточки заменены спейсерами по измеренным высотам (ResizeObserver)
 *   или оценке, общая высота списка сохраняется;
 * - высоты кэшируются по ширине колонки и id и переживают remount;
 * - списки до MASONRY_SMALL карточек рендерятся целиком;
 * - single — одноколоночный список (лента, строки).
 * Скролл-контейнер — ближайший прокручиваемый предок.
 */
export default function MasonryGrid<T>({
  items,
  renderItem,
  getKey,
  minColWidth = 224,
  gap = 10,
  single = false,
  className,
  itemClassName = "masonry-item",
  estimateHeight = 220,
  cacheScope
}: MasonryGridProps<T>) {
  const scope = cacheScope ?? (single ? "single" : "grid")
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLElement | null>(null)
  const [width, setWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1024
  )
  const [win, setWin] = useState<VirtualWindow>(() => quantizeWindow(0, 900))
  const [, setHeightVersion] = useState(0)

  const cols = columnCountForWidth(width, minColWidth, gap, single)
  const colWidth = Math.max(0, (width - gap * (cols - 1)) / cols)
  const bucketRef = useRef(colWidth)
  bucketRef.current = colWidth
  const scopeRef = useRef(scope)
  scopeRef.current = scope

  // Высоты, заложенные в текущий рендер: ResizeObserver сравнивает с
  // ними фактические, чтобы понять дельту спейсеров.
  const assumedRef = useRef(new Map<string, number>())

  const syncWindow = useCallback(() => {
    const root = rootRef.current
    if (!root) return
    let scroller = scrollerRef.current
    if (!scroller || !scroller.contains(root)) {
      scroller = findScrollContainer(root)
      scrollerRef.current = scroller
    }
    const rootRect = root.getBoundingClientRect()
    let viewTop: number
    let viewHeight: number
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect()
      // Верх сетки в координатах содержимого скролл-контейнера.
      const gridTop = rootRect.top - scrollerRect.top + scroller.scrollTop
      viewTop = scroller.scrollTop - gridTop
      viewHeight = scroller.clientHeight
    } else {
      viewTop = -rootRect.top
      viewHeight = window.innerHeight
    }
    const next = quantizeWindow(viewTop, viewHeight)
    setWin(prev =>
      prev.top === next.top && prev.bottom === next.bottom ? prev : next
    )
  }, [])

  // Ширина контейнера: точное значение до первой отрисовки, дальше RO.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (root.clientWidth) setWidth(root.clientWidth)
    if (typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      const w = root.clientWidth
      if (w) setWidth(prev => (Math.abs(prev - w) > 0.5 ? w : prev))
    })
    ro.observe(root)
    return () => ro.disconnect()
  }, [])

  // Скролл и ресайз двигают окно; обработчик дешёвый: квантование
  // отсекает перерисовку, пока окно не сдвинется на шаг.
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let scroller = findScrollContainer(root)
    scrollerRef.current = scroller
    const schedule = () => syncWindow()
    const attach = (target: HTMLElement | Window) =>
      target.addEventListener("scroll", schedule, { passive: true })
    const detach = (target: HTMLElement | Window) =>
      target.removeEventListener("scroll", schedule)
    attach(scroller ?? window)
    const onResize = () => {
      const next = findScrollContainer(root)
      if (next !== scroller) {
        detach(scroller ?? window)
        scroller = next
        scrollerRef.current = next
        attach(scroller ?? window)
      }
      schedule()
    }
    window.addEventListener("resize", onResize)
    window.visualViewport?.addEventListener("resize", schedule)
    syncWindow()
    return () => {
      detach(scroller ?? window)
      window.removeEventListener("resize", onResize)
      window.visualViewport?.removeEventListener("resize", schedule)
    }
  }, [syncWindow])

  // Смена раздела/фильтра/колонок: окно пересчитать от текущего
  // scrollTop до отрисовки, чтобы не мигать чужим куском списка.
  // Восстановление scrollTop в App сработает следом через scroll.
  useLayoutEffect(() => {
    syncWindow()
  }, [items, cols, width, syncWindow])

  // Измерение карточек одним ResizeObserver на сетку.
  const itemObserverRef = useRef<ResizeObserver | null>(null)
  const bumpScheduledRef = useRef(false)
  const pendingScrollDeltaRef = useRef(0)
  useLayoutEffect(() => {
    const delta = pendingScrollDeltaRef.current
    if (!delta) return
    pendingScrollDeltaRef.current = 0
    const scroller = scrollerRef.current
    if (scroller) scroller.scrollTop += delta
    else window.scrollBy(0, delta)
  })
  const getItemObserver = useCallback((): ResizeObserver | null => {
    if (typeof ResizeObserver === "undefined") return null
    if (itemObserverRef.current) return itemObserverRef.current
    const ro = new ResizeObserver(entries => {
      let changed = false
      // Карточки целиком выше видимой области: если фактическая высота
      // разошлась с заложенной (картинка догрузилась, оценка промахнулась),
      // сдвигаем scrollTop на ту же дельту, иначе видимое прыгнет.
      let scrollDelta = 0
      const scroller = scrollerRef.current
      const scrollerTop = scroller
        ? scroller.getBoundingClientRect().top
        : 0
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        const key = el.dataset.masonryKey
        if (!key) continue
        const raw =
          entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        const height = Math.round(raw)
        if (!height) continue
        const prev = assumedRef.current.get(key)
        setCachedHeight(scopeRef.current, bucketRef.current, key, height)
        if (prev === undefined || Math.abs(height - prev) < 1) continue
        changed = true
        if (el.getBoundingClientRect().bottom <= scrollerTop + 1) {
          scrollDelta += height - prev
        }
      }
      if (scrollDelta) pendingScrollDeltaRef.current += scrollDelta
      if (changed && !bumpScheduledRef.current) {
        bumpScheduledRef.current = true
        requestAnimationFrame(() => {
          bumpScheduledRef.current = false
          setHeightVersion(v => v + 1)
        })
      }
    })
    itemObserverRef.current = ro
    return ro
  }, [])

  useEffect(
    () => () => {
      itemObserverRef.current?.disconnect()
      itemObserverRef.current = null
    },
    []
  )

  // Стабильный ref на карточку: инлайн-стрелка заставляла бы React
  // переподписывать ResizeObserver на каждой перерисовке списка.
  const itemRefsRef = useRef(
    new Map<string, (el: HTMLDivElement | null) => void>()
  )
  const itemElsRef = useRef(new Map<string, HTMLDivElement>())
  const itemRef = (key: string) => {
    let ref = itemRefsRef.current.get(key)
    if (!ref) {
      ref = (el: HTMLDivElement | null) => {
        const ro = getItemObserver()
        if (el) {
          el.dataset.masonryKey = key
          itemElsRef.current.set(key, el)
          ro?.observe(el)
        } else {
          const prev = itemElsRef.current.get(key)
          if (prev) ro?.unobserve(prev)
          itemElsRef.current.delete(key)
          itemRefsRef.current.delete(key)
        }
      }
      itemRefsRef.current.set(key, ref)
    }
    return ref
  }

  const small = items.length <= MASONRY_SMALL
  const winTop = small ? -Infinity : win.top
  const winBottom = small ? Infinity : win.bottom
  const columns = distributeColumns(items, cols)
  const assumed = new Map<string, number>()

  const renderedColumns = columns.map((colItems, colIdx) => {
    const heights = colItems.map(item => {
      const key = getKey(item)
      const height =
        getCachedHeight(scope, colWidth, key) ?? estimateHeight
      assumed.set(key, height)
      return height
    })
    const slice = sliceColumn(heights, gap, winTop, winBottom)
    return (
      <div key={colIdx} className="masonry-col">
        <div
          aria-hidden
          style={{ height: slice.topSpacer, flexShrink: 0 }}
        />
        {colItems.slice(slice.start, slice.end).map((item, i) => {
          const key = getKey(item)
          const isColumnLast = slice.start + i === colItems.length - 1
          return (
            <div
              key={key}
              ref={itemRef(key)}
              className={itemClassName}
              style={{
                flexShrink: 0,
                marginBottom: isColumnLast ? 0 : gap
              }}
            >
              {renderItem(item)}
            </div>
          )
        })}
        <div
          aria-hidden
          style={{ height: slice.bottomSpacer, flexShrink: 0 }}
        />
      </div>
    )
  })
  assumedRef.current = assumed

  return (
    <div
      ref={rootRef}
      className={
        "masonry-grid" +
        (single ? " masonry-single" : "") +
        (className ? " " + className : "")
      }
      style={{ gap }}
    >
      {renderedColumns}
    </div>
  )
}
