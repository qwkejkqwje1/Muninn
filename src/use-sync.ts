import { useEffect, useRef } from "react"
import { SignalClient } from "./core/signal"

// Расписание подтягивания чужих правок, вынесенное из App.tsx:
// polling (10 с без signal-канала, 60 с при живом сокете),
// мгновенный сигнал о чужой generation, online/visibilitychange.
// Сам pullRemote остаётся в App: он замыкается на сессию и
// состояние интерфейса; здесь только когда дёргать и guard от
// параллельных вызовов.
export function useSyncPull(
  pullRemote: () => Promise<void>,
  getCurrentGeneration: () => number
) {
  const pullRef = useRef(pullRemote)
  pullRef.current = pullRemote
  const generationRef = useRef(getCurrentGeneration)
  generationRef.current = getCurrentGeneration
  const runningRef = useRef(false)

  useEffect(() => {
    const pull = () => {
      if (document.visibilityState !== "visible") return
      if (runningRef.current) return
      runningRef.current = true
      void pullRef.current()
        .catch(() => {})
        .finally(() => { runningRef.current = false })
    }
    const signal = new SignalClient({
      onGeneration: () => pull(),
      getCurrentGeneration: () => generationRef.current()
    })
    signal.start()
    let timer = 0
    const schedule = () => {
      timer = window.setTimeout(() => {
        pull()
        schedule()
      }, signal.pollIntervalMs())
    }
    schedule()
    window.addEventListener("online", pull)
    document.addEventListener("visibilitychange", pull)
    return () => {
      window.removeEventListener("online", pull)
      document.removeEventListener("visibilitychange", pull)
      clearTimeout(timer)
      signal.stop()
    }
  }, [])
}
