// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, expect, it } from "vitest"
import MasonryGrid, {
  MASONRY_SMALL,
  clearHeightCache,
  columnCountForWidth,
  distributeColumns,
  getCachedHeight,
  heightCacheKey,
  quantizeWindow,
  setCachedHeight,
  sliceColumn,
  widthBucket
} from "./MasonryGrid"

it("колонки: телефон 1–2, широкий экран по минимальной ширине, single всегда 1", () => {
  expect(columnCountForWidth(360, 224, 10)).toBe(1)
  expect(columnCountForWidth(390, 224, 10)).toBe(2)
  expect(columnCountForWidth(599, 224, 10)).toBe(2)
  expect(columnCountForWidth(1200, 224, 10)).toBe(5)
  expect(columnCountForWidth(1920, 224, 10)).toBe(8)
  expect(columnCountForWidth(1920, 224, 10, true)).toBe(1)
})

it("round-robin сохраняет порядок слева направо по строкам", () => {
  expect(distributeColumns([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([
    [1, 4, 7],
    [2, 5],
    [3, 6]
  ])
  expect(distributeColumns([], 2)).toEqual([[], []])
  expect(distributeColumns(["а"], 1)).toEqual([["а"]])
})

it("окно квантуется: мелкий скролл не двигает границы, overscan учтён", () => {
  const a = quantizeWindow(5000, 800, 1200, 400)
  const b = quantizeWindow(5100, 800, 1200, 400)
  expect(a).toEqual(b)
  expect(a.top).toBeLessThanOrEqual(5000 - 1200)
  expect(a.bottom).toBeGreaterThanOrEqual(5000 + 800 + 1200)
  const c = quantizeWindow(5600, 800, 1200, 400)
  expect(c.top).toBeGreaterThan(a.top)
})

it("срез колонки: спейсеры сохраняют общую высоту", () => {
  // Высоты 100, зазор 10: карточки на 0, 110, 220, 330, итого 430.
  const slice = sliceColumn([100, 100, 100, 100], 10, 115, 225)
  expect(slice).toEqual({
    start: 1,
    end: 3,
    topSpacer: 110,
    bottomSpacer: 100,
    totalHeight: 430
  })
  // Спейсеры + рендер с marginBottom у каждой карточки = та же высота.
  const rendered = 110 + (100 + 10) + (100 + 10) + 100
  expect(rendered).toBe(slice.totalHeight)
})

it("срез колонки: окно выше, ниже, пустая колонка и рендер целиком", () => {
  const heights = [100, 100, 100]
  expect(sliceColumn(heights, 10, -2000, -100)).toEqual({
    start: 0,
    end: 0,
    topSpacer: 0,
    bottomSpacer: 320,
    totalHeight: 320
  })
  expect(sliceColumn(heights, 10, 1000, 2000)).toEqual({
    start: 3,
    end: 3,
    topSpacer: 320,
    bottomSpacer: 0,
    totalHeight: 320
  })
  expect(sliceColumn([], 10, 0, 1000)).toEqual({
    start: 0,
    end: 0,
    topSpacer: 0,
    bottomSpacer: 0,
    totalHeight: 0
  })
  // SMALL-режим: бесконечное окно рендерит всё без спейсеров.
  const all = sliceColumn(heights, 10, -Infinity, Infinity)
  expect(all.start).toBe(0)
  expect(all.end).toBe(3)
  expect(all.topSpacer).toBe(0)
  expect(all.bottomSpacer).toBe(0)
  expect(MASONRY_SMALL).toBe(40)
})

it("срез всегда покрывает видимую область и не теряет высоту", () => {
  // Детерминированный набор разных высот, как карточки с картинками и без.
  const heights = Array.from(
    { length: 500 },
    (_, i) => 80 + ((i * 137) % 260)
  )
  const gap = 10
  const offsets: number[] = []
  let acc = 0
  for (const h of heights) {
    offsets.push(acc)
    acc += h + gap
  }
  const total = acc - gap
  for (let viewTop = 0; viewTop < total; viewTop += 977) {
    const win = quantizeWindow(viewTop, 800)
    const slice = sliceColumn(heights, gap, win.top, win.bottom)
    expect(slice.totalHeight).toBe(total)
    // Первая видимая карточка отрендерена, последняя видимая тоже.
    const firstVisible = heights.findIndex(
      (h, i) => offsets[i] + h > viewTop
    )
    const lastVisible =
      heights.length -
      1 -
      [...heights].reverse().findIndex((_, i) => {
        const idx = heights.length - 1 - i
        return offsets[idx] < viewTop + 800
      })
    expect(slice.start).toBeLessThanOrEqual(firstVisible)
    expect(slice.end).toBeGreaterThan(lastVisible)
    // Спейсеры + отрендеренное с зазорами = полная высота колонки.
    let rendered = slice.topSpacer + slice.bottomSpacer
    for (let i = slice.start; i < slice.end; i++) {
      rendered += heights[i] + (i === heights.length - 1 ? 0 : gap)
    }
    expect(rendered).toBe(total)
    // Окно не раздувается: рендерим заметно меньше всей колонки.
    expect(slice.end - slice.start).toBeLessThan(60)
  }
})

beforeEach(() => clearHeightCache())

it("кэш высот: ключ по области, округлённой ширине и id", () => {
  expect(widthBucket(238)).toBe(widthBucket(244))
  expect(heightCacheKey("grid", 238, "n1")).toBe(
    heightCacheKey("grid", 244, "n1")
  )
  expect(heightCacheKey("grid", 238, "n1")).not.toBe(
    heightCacheKey("grid", 320, "n1")
  )
  expect(heightCacheKey("grid", 238, "n1")).not.toBe(
    heightCacheKey("feed", 238, "n1")
  )
  expect(heightCacheKey("grid", 238, "n1")).not.toBe(
    heightCacheKey("grid", 238, "n2")
  )

  setCachedHeight("grid", 240, "n1", 187)
  // Та же ширина в пределах округления — попадание после remount.
  expect(getCachedHeight("grid", 243, "n1")).toBe(187)
  // Другая ширина или область — промах, высота будет перемерена.
  expect(getCachedHeight("grid", 400, "n1")).toBeUndefined()
  expect(getCachedHeight("feed", 240, "n1")).toBeUndefined()
  // Перезапись после правки заметки.
  setCachedHeight("grid", 240, "n1", 260)
  expect(getCachedHeight("grid", 240, "n1")).toBe(260)
})

// --- Smoke-рендер в jsdom: окно, спейсеры, измерение -------------------

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true

class MockResizeObserver {
  static instances: MockResizeObserver[] = []
  observed = new Set<Element>()
  constructor(
    private callback: (entries: unknown[]) => void
  ) {
    MockResizeObserver.instances.push(this)
  }
  observe(el: Element) {
    this.observed.add(el)
  }
  unobserve(el: Element) {
    this.observed.delete(el)
  }
  disconnect() {
    this.observed.clear()
  }
  trigger(el: Element, height: number) {
    this.callback([
      { target: el, borderBoxSize: [{ blockSize: height }], contentRect: { height } }
    ])
  }
}

function renderGrid(count: number) {
  MockResizeObserver.instances = []
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    MockResizeObserver
  const host = document.createElement("div")
  host.style.overflowY = "auto"
  document.body.appendChild(host)
  const root = createRoot(host)
  const items = Array.from({ length: count }, (_, i) => `n${i}`)
  act(() => {
    root.render(
      createElement(MasonryGrid<string>, {
        items,
        getKey: (id: string) => id,
        renderItem: (id: string) =>
          createElement("div", { "data-card": true }, id)
      })
    )
  })
  return {
    host,
    cleanup: () => {
      act(() => root.unmount())
      host.remove()
    }
  }
}

it("500 карточек: в DOM только окно, остальное спейсерами", () => {
  const { host, cleanup } = renderGrid(500)
  const cards = host.querySelectorAll("[data-card]")
  expect(cards.length).toBeGreaterThan(0)
  expect(cards.length).toBeLessThan(80)
  // Спейсеры держат полную высоту: суммарно десятки тысяч px.
  const spacers = [...host.querySelectorAll<HTMLElement>("[aria-hidden]")]
  const spacerTotal = spacers.reduce(
    (sum, el) => sum + parseFloat(el.style.height || "0"),
    0
  )
  expect(spacerTotal).toBeGreaterThan(10000)
  cleanup()
})

it("SMALL-список рендерится целиком", () => {
  const { host, cleanup } = renderGrid(MASONRY_SMALL)
  expect(host.querySelectorAll("[data-card]").length).toBe(MASONRY_SMALL)
  cleanup()
})

it("ResizeObserver пишет измеренную высоту в кэш по ширине и id", async () => {
  const { host, cleanup } = renderGrid(100)
  const item = host.querySelector<HTMLElement>("[data-masonry-key]")
  expect(item).not.toBeNull()
  const key = item!.dataset.masonryKey!
  const observer = MockResizeObserver.instances.find(ro =>
    ro.observed.has(item!)
  )
  expect(observer).toBeDefined()
  act(() => observer!.trigger(item!, 333))
  // Ширина колонки в jsdom: innerWidth 1024, 4 колонки по ~248px.
  expect(getCachedHeight("grid", 248, key)).toBe(333)
  // Перерисовка по rAF после измерения не падает и окно на месте.
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 60))
  })
  expect(host.querySelectorAll("[data-card]").length).toBeGreaterThan(0)
  cleanup()
})
