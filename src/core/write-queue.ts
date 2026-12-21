// Очередь записей: действия выполняются строго по одному, ни одно не отклоняется.
export function createWriteQueue(onBusy: (busy: boolean) => void) {
  let tail: Promise<unknown> = Promise.resolve()
  let size = 0
  return function enqueue<T>(action: () => Promise<T>): Promise<T> {
    if (size++ === 0) onBusy(true)
    const result = tail.then(action).finally(() => {
      if (--size === 0) onBusy(false)
    })
    tail = result.catch(() => {})
    return result
  }
}
