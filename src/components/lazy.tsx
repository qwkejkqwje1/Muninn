import { Suspense, lazy, type ComponentProps, type ComponentType } from "react"

// Компонент загружается отдельным чанком при первом показе.
export function deferred<T extends ComponentType<any>>(load: () => Promise<T>) {
  const Inner = lazy(async () => ({ default: await load() }))
  return function Deferred(props: ComponentProps<T>) {
    return (
      <Suspense fallback={<div role="status">Загрузка…</div>}>
        <Inner {...(props as any)} />
      </Suspense>
    )
  }
}
