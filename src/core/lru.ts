// LRU-кэш с лимитом по байтам и дедупликацией одновременных
// загрузок одного ключа. Логика Astra, адаптирована при интеграции
// 0.1.6; чистая, тестируется без браузера.
export class LRU<T> {
  private values = new Map<string, { value: T; bytes: number }>()
  private pending = new Map<string, Promise<T>>()

  used = 0

  constructor(readonly max: number) {}

  peek(key: string): T | null {
    const hit = this.values.get(key)
    if (!hit) return null

    // Чтение делает запись самой свежей.
    this.values.delete(key)
    this.values.set(key, hit)
    return hit.value
  }

  load(
    key: string,
    fetcher: () => Promise<T>,
    size: (value: T) => number
  ): Promise<T> {
    const value = this.peek(key)
    if (value !== null) return Promise.resolve(value)

    const existing = this.pending.get(key)
    if (existing) return existing

    const job = Promise.resolve()
      .then(fetcher)
      .then(loaded => {
        const bytes = size(loaded)

        // Значение больше всего лимита отдаём вызывающему,
        // но в кэше не удерживаем.
        if (bytes <= this.max) {
          while (this.used + bytes > this.max) {
            const oldest = this.values.entries().next().value
            if (!oldest) break
            this.used -= oldest[1].bytes
            this.values.delete(oldest[0])
          }
          this.used += bytes
          this.values.set(key, { value: loaded, bytes })
        }

        return loaded
      })
      .finally(() => {
        // После сбоя повторная попытка должна снова идти в сеть.
        this.pending.delete(key)
      })

    this.pending.set(key, job)
    return job
  }
}
