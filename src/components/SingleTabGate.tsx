import { useEffect, useState, type ReactNode } from "react"

// Офлайн-очередь одна на хранилище, поэтому писать может только одна вкладка.
export default function SingleTabGate({ children }: { children: ReactNode }) {
  const [owner, setOwner] = useState(() => !navigator.locks)
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    if (!navigator.locks) return
    const abort = new AbortController()
    let release: (() => void) | undefined
    const timer = window.setTimeout(() => setSlow(true), 300)

    navigator.locks.request("muninn-single-tab", { signal: abort.signal },
      () => {
        if (abort.signal.aborted) return Promise.resolve()
        setOwner(true)
        return new Promise<void>(resolve => { release = resolve })
      }).catch(() => {})

    return () => {
      window.clearTimeout(timer)
      abort.abort()
      release?.()
    }
  }, [])

  if (owner) return <>{children}</>
  if (!slow) return null
  return (
    <p role="status" style={{ padding: 24, textAlign: "center" }}>
      Muninn уже открыт в другой вкладке или окне. Закройте его,
      и здесь приложение откроется само.
    </p>
  )
}
