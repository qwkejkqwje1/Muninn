import { useEffect } from "react"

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
