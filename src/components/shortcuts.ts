import { useEffect, useRef } from "react"

type Toggle = (update: (v: boolean) => boolean) => void

// Ctrl+\ сворачивает панель; свайп от левого края открывает её на телефоне.
export function useRailGestures(setMini: Toggle, setDrawer: (open: boolean) => void) {
  useEffect(() => {
    let start: { x: number; y: number } | null = null
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === "Backslash") {
        e.preventDefault()
        setMini(v => !v)
      }
    }
    const down = (e: TouchEvent) => {
      const t = e.touches[0]
      start = t.clientX < 28 ? { x: t.clientX, y: t.clientY } : null
    }
    const up = (e: TouchEvent) => {
      const t = e.changedTouches[0]
      if (start && t.clientX - start.x > 70 && Math.abs(t.clientY - start.y) < 60) {
        setDrawer(true)
      }
      start = null
    }
    addEventListener("keydown", key)
    addEventListener("touchstart", down, { passive: true })
    addEventListener("touchend", up, { passive: true })
    return () => {
      removeEventListener("keydown", key)
      removeEventListener("touchstart", down)
      removeEventListener("touchend", up)
    }
  }, [setMini, setDrawer])
}

// Стрелки перемещают по карточкам (Enter обрабатывает сама карточка).
export function useListKeys() {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      const onCard = active?.hasAttribute("data-card")
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector(".overlay")) return
      if (!onCard && active && active !== document.body) return
      const cards = [...document.querySelectorAll<HTMLElement>("[data-card]")]
      const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1
        : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0
      if (!step || !cards.length) return
      e.preventDefault()
      const at = onCard ? cards.indexOf(active!) + step : 0
      const next = cards[Math.max(0, Math.min(cards.length - 1, at))]
      next.tabIndex = -1
      next.focus()
      next.scrollIntoView({ block: "nearest" })
    }
    addEventListener("keydown", key)
    return () => removeEventListener("keydown", key)
  }, [])
}

// Свайп по карточке: вправо — в архив, влево — в корзину.
export function useCardSwipe(act: (id: string, action: "archive" | "trash") => void) {
  const latest = useRef(act)
  latest.current = act
  useEffect(() => {
    let card: HTMLElement | null = null
    let id = "", x = 0, y = 0, dx = 0
    const reset = () => {
      if (card) card.style.transform = card.style.opacity = ""
      card = null
    }
    const down = (e: TouchEvent) => {
      reset()
      const main = (e.target as Element).closest?.<HTMLElement>("[data-card]")
      const t = e.touches[0]
      if (!main || e.touches.length > 1 || t.clientX < 28) return
      card = main.parentElement
      id = main.dataset.noteId!
      x = t.clientX; y = t.clientY; dx = 0
    }
    const move = (e: TouchEvent) => {
      if (!card) return
      dx = e.touches[0].clientX - x
      // Вертикальная прокрутка важнее свайпа.
      if (Math.abs(e.touches[0].clientY - y) > 40) return reset()
      if (Math.abs(dx) > 20) {
        card.style.transform = `translateX(${dx}px)`
        card.style.opacity = String(Math.max(0.3, 1 - Math.abs(dx) / 300))
      }
    }
    const up = () => {
      if (card && Math.abs(dx) > 110) latest.current(id, dx > 0 ? "archive" : "trash")
      reset()
    }
    addEventListener("touchstart", down, { passive: true })
    addEventListener("touchmove", move, { passive: true })
    addEventListener("touchend", up)
    addEventListener("touchcancel", reset)
    return () => {
      removeEventListener("touchstart", down)
      removeEventListener("touchmove", move)
      removeEventListener("touchend", up)
      removeEventListener("touchcancel", reset)
    }
  }, [])
}
