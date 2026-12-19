import {
  useEffect,
  useMemo,
  useRef,
  useState
} from "react"

import type { Note } from "../core/models"
import { noteTitle } from "../core/models"
import {
  graphData,
  GRAPH_LIMIT,
  type GraphData
} from "../core/graph-data"
import {
  isLinkable,
  normalizeTitle
} from "../core/links"

// Граф заметок на своём canvas: force-layout (отталкивание,
// пружины по wiki-ссылкам, центрирование), пан и зум мышью и
// пальцем, клик по узлу открывает заметку. Без библиотек.
// root задан — компактный локальный граф в редакторе.

interface GraphProps {
  notes: Note[]
  open: (id: string) => void
  root?: string
  templates: boolean
}

interface SimNode {
  id: string
  title: string
  folder: string
  degree: number
  x: number
  y: number
  vx: number
  vy: number
  r: number
}

export function Graph({
  notes,
  open,
  root,
  templates
}: GraphProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const zoomRef = useRef<(factor: number) => void>(() => {})
  const redrawRef = useRef<() => void>(() => {})
  const termRef = useRef("")
  const openRef = useRef(open)
  openRef.current = open
  // Подпись структуры графа: пока узлы и рёбра те же, симуляция
  // не перезапускается от каждого автосохранения.
  const signatureRef = useRef("")

  const [query, setQuery] = useState("")
  const [folder, setFolder] = useState("")
  const [tag, setTag] = useState("")
  const [connected, setConnected] = useState(false)
  const [depth, setDepth] = useState(1)

  useEffect(() => {
    termRef.current = normalizeTitle(query)
    redrawRef.current()
  }, [query])

  const data = useMemo(
    () => graphData(notes, {
      folder: root ? undefined : folder || undefined,
      tag: root ? undefined : tag || undefined,
      connected: root ? false : connected,
      root,
      depth,
      templates
    }),
    [notes, folder, tag, connected, root, depth, templates]
  )

  const folders = useMemo(
    () => [...new Set(
      notes.filter(isLinkable).map(n => n.folder)
    )].sort(),
    [notes]
  )
  const tags = useMemo(
    () => [...new Set(
      notes.filter(isLinkable).flatMap(n => n.tags)
    )].sort(),
    [notes]
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rawContext = canvas.getContext("2d")
    if (!rawContext) return
    const context: CanvasRenderingContext2D = rawContext

    const style = getComputedStyle(canvas)
    const color = (name: string) =>
      style.getPropertyValue("--" + name).trim() || "#888"
    const palette = [1, 2, 3, 4, 5, 6].map(i =>
      color("graph-" + i)
    )
    const mini = Boolean(root)
    const space = mini ? 52 : 120

    const signature =
      data.nodes.map(n => n.note.id).join(",") +
      "|" +
      data.edges.map(([a, b]) => a + ">" + b).join(",")

    // Позиции переживают перерисовки с той же структурой.
    const previous = (canvas as HTMLCanvasElement & {
      __muninnNodes?: Map<string, SimNode>
    }).__muninnNodes
    const sameStructure = signatureRef.current === signature
    signatureRef.current = signature

    const nodes: SimNode[] = data.nodes.map((node, i) => {
      const old = sameStructure
        ? previous?.get(node.note.id)
        : undefined
      const angle = i * 2.4
      const radius = space * Math.sqrt(i) * 0.73
      return {
        id: node.note.id,
        title: noteTitle(node.note),
        folder: node.note.folder,
        degree: node.degree,
        x: old?.x ?? radius * Math.cos(angle),
        y: old?.y ?? radius * Math.sin(angle),
        vx: 0,
        vy: 0,
        r: mini
          ? node.note.id === root
            ? 9
            : 4 + Math.min(3, node.degree)
          : 6 + Math.min(16, Math.sqrt(node.degree) * 3)
      }
    })
    const nodeMap = new Map(nodes.map(n => [n.id, n]))
    ;(canvas as HTMLCanvasElement & {
      __muninnNodes?: Map<string, SimNode>
    }).__muninnNodes = nodeMap
    const edges = data.edges
      .map(([a, b]) => [nodeMap.get(a), nodeMap.get(b)] as const)
      .filter(
        (pair): pair is readonly [SimNode, SimNode] =>
          Boolean(pair[0] && pair[1])
      )

    const folderColor = (node: SimNode) =>
      node.id === root
        ? color("accent")
        : palette[
            Math.abs(folders.indexOf(node.folder)) % palette.length
          ]

    let width = 0
    let height = 0
    let scaleK = 1
    let offsetX = 0
    let offsetY = 0
    let frame = 0
    let tick = 0
    let viewReady = false
    const count = nodes.length

    function draw() {
      const term = termRef.current
      context.clearRect(0, 0, width, height)
      context.save()
      context.translate(offsetX, offsetY)
      context.scale(scaleK, scaleK)

      context.strokeStyle = color("border")
      context.lineWidth = 1 / scaleK
      context.beginPath()
      for (const [a, b] of edges) {
        context.moveTo(a.x, a.y)
        context.lineTo(b.x, b.y)
      }
      context.stroke()

      for (const node of nodes) {
        const match =
          term && normalizeTitle(node.title).includes(term)
        const nodeColor = folderColor(node)
        context.globalAlpha = term && !match ? 0.22 : 1

        if (match || node.id === root) {
          context.beginPath()
          context.arc(node.x, node.y, node.r + 5, 0, 7)
          context.strokeStyle = nodeColor
          context.lineWidth = 1.5 / scaleK
          context.stroke()
        }

        context.beginPath()
        context.arc(node.x, node.y, node.r, 0, 7)
        context.fillStyle = nodeColor
        context.fill()

        if (match || scaleK > (mini ? 0.9 : 0.53)) {
          context.fillStyle = color("text")
          context.textAlign = "center"
          context.font = `${12 / scaleK}px system-ui, sans-serif`
          context.fillText(
            node.title.slice(0, 26),
            node.x,
            node.y + node.r + 15 / scaleK
          )
        }
      }

      context.globalAlpha = 1
      context.restore()
    }

    function step() {
      tick++
      let energy = 0
      // Для больших графов чередуем выборки вместо полного
      // квадратичного перебора: 2000 узлов не вешают вкладку.
      const stride = Math.max(1, Math.ceil(count / 75))

      for (let i = 0; i < count; i++) {
        const a = nodes[i]
        a.vx -= a.x * 0.009
        a.vy -= a.y * (mini ? 0.045 : 0.009)
        for (
          let j = i + 1 + (tick % stride);
          j < count;
          j += stride
        ) {
          const b = nodes[j]
          const dx = a.x - b.x
          const dy = a.y - b.y
          const d = dx * dx + dy * dy + 2
          const force = Math.min(
            0.3,
            (space * space * 0.022 * stride) / d
          )
          a.vx += dx * force
          a.vy += dy * force
          b.vx -= dx * force
          b.vy -= dy * force
        }
      }

      for (const [a, b] of edges) {
        const dx = a.x - b.x
        const dy = a.y - b.y
        const force =
          0.034 * (1 - space / (Math.hypot(dx, dy) || 1))
        a.vx -= dx * force
        a.vy -= dy * force
        b.vx += dx * force
        b.vy += dy * force
      }

      for (const node of nodes) {
        if (node.id === root) continue
        node.vx *= 0.67
        node.vy *= 0.67
        node.x += node.vx
        node.y += node.vy
        energy += Math.abs(node.vx) + Math.abs(node.vy)
      }

      draw()
      if (tick < 150 && energy > count * 0.035) {
        frame = requestAnimationFrame(step)
      }
    }

    const resize = new ResizeObserver(() => {
      width = canvas.clientWidth
      height = canvas.clientHeight
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.max(1, width * ratio)
      canvas.height = Math.max(1, height * ratio)
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      if (!viewReady) {
        // Вид центрируем один раз: мобильная адресная строка
        // дёргает resize и не должна сбрасывать пан/зум.
        viewReady = true
        offsetX = width / 2
        offsetY = height / 2
        scaleK = Math.min(
          1,
          Math.min(width, height * (mini ? 1.45 : 1)) /
            (space * Math.sqrt(count || 1) * 1.65)
        )
      }
      draw()
    })
    resize.observe(canvas)

    if (sameStructure) {
      draw()
    } else {
      step()
    }

    function zoomBy(
      factor: number,
      px = width / 2,
      py = height / 2
    ) {
      const next = Math.max(0.025, Math.min(6, scaleK * factor))
      offsetX = px - ((px - offsetX) * next) / scaleK
      offsetY = py - ((py - offsetY) * next) / scaleK
      scaleK = next
      draw()
    }

    redrawRef.current = draw
    zoomRef.current = zoomBy

    canvas.onwheel = event => {
      event.preventDefault()
      zoomBy(
        Math.exp(-event.deltaY * 0.001),
        event.offsetX,
        event.offsetY
      )
    }

    const points = new Map<number, [number, number]>()
    let travel = 0
    const pinchDistance = () => {
      const [a, b] = [...points.values()]
      return Math.hypot(a[0] - b[0], a[1] - b[1])
    }
    const hit = (event: PointerEvent) =>
      nodes.find(node =>
        Math.hypot(
          event.offsetX - offsetX - node.x * scaleK,
          event.offsetY - offsetY - node.y * scaleK
        ) < Math.max(12, node.r * scaleK + 4)
      )

    canvas.onpointerdown = event => {
      canvas.setPointerCapture(event.pointerId)
      points.set(event.pointerId, [event.offsetX, event.offsetY])
      travel = points.size > 1 ? 10 : 0
    }
    canvas.onpointermove = event => {
      const point = points.get(event.pointerId)
      if (!point) {
        canvas.title = hit(event)?.title ?? ""
        return
      }
      const before = points.size === 2 ? pinchDistance() : 0
      points.set(event.pointerId, [event.offsetX, event.offsetY])
      if (before) {
        zoomBy(
          pinchDistance() / before,
          event.offsetX,
          event.offsetY
        )
      } else {
        const dx = event.offsetX - point[0]
        const dy = event.offsetY - point[1]
        travel += Math.hypot(dx, dy)
        offsetX += dx
        offsetY += dy
        draw()
      }
    }
    canvas.onpointerup = event => {
      points.delete(event.pointerId)
      const node = hit(event)
      if (travel < 6 && node) openRef.current(node.id)
    }
    canvas.onpointercancel = event => {
      points.delete(event.pointerId)
    }

    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      canvas.onwheel = null
      canvas.onpointerdown = null
      canvas.onpointermove = null
      canvas.onpointerup = null
      canvas.onpointercancel = null
    }
    // folders нужен только для цвета; его смена без смены
    // структуры графа перерисовку не требует.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, root])

  return (
    <div className={root ? "graph graph-mini" : "graph"}>
      {root ? (
        <button
          type="button"
          className="graph-depth"
          title="Глубина локального графа"
          onClick={() => setDepth(depth === 1 ? 2 : 1)}
        >
          Глубина {depth}
        </button>
      ) : (
        <div className="graph-filters">
          <input
            placeholder="Поиск по графу"
            value={query}
            spellCheck={false}
            onChange={e => setQuery(e.target.value)}
          />
          <select
            value={folder}
            onChange={e => setFolder(e.target.value)}
            aria-label="Папка"
          >
            <option value="">Все папки</option>
            {folders.filter(Boolean).map(name => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <select
            value={tag}
            onChange={e => setTag(e.target.value)}
            aria-label="Тег"
          >
            <option value="">Все теги</option>
            {tags.map(name => (
              <option key={name} value={name}>#{name}</option>
            ))}
          </select>
          <label className="graph-connected">
            <input
              type="checkbox"
              checked={connected}
              onChange={() => setConnected(!connected)}
            />
            Только связанные
          </label>
        </div>
      )}

      <canvas ref={canvasRef} className="graph-canvas" />

      {!root && (
        <div className="graph-zoom">
          <button
            type="button"
            aria-label="Увеличить"
            onClick={() => zoomRef.current(1.25)}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Уменьшить"
            onClick={() => zoomRef.current(0.8)}
          >
            −
          </button>
        </div>
      )}

      {data.total > GRAPH_LIMIT && (
        <small className="muted">
          Показаны первые {GRAPH_LIMIT} из {data.total} заметок
        </small>
      )}
      {!data.total && (
        <small className="muted">
          {root
            ? "Связей пока нет: добавьте [[ссылку]] на другую заметку"
            : "Нет заметок для графа"}
        </small>
      )}
    </div>
  )
}

export type { GraphData }
