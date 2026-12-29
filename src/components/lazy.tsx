import { Suspense, lazy, type ComponentProps, type ComponentType } from "react"

// Компонент загружается отдельным чанком при первом показе.
// 1.0.26: после деплоя старая вкладка может просить чанк прежней
// сборки. Один автоматический reload подхватывает новую версию
// вместо экрана ошибки; второй сбой подряд уже показывает ошибку.
export function deferred<T extends ComponentType<any>>(load: () => Promise<T>) {
  const Inner = lazy(async () => {
    try {
      const loaded = await load()
      sessionStorage.removeItem("muninn.chunk-reload")
      return { default: loaded }
    } catch (error) {
      if (!sessionStorage.getItem("muninn.chunk-reload")) {
        sessionStorage.setItem("muninn.chunk-reload", "1")
        location.reload()
        return new Promise<never>(() => {})
      }
      throw error
    }
  })
  return function Deferred(props: ComponentProps<T>) {
    return (
      <Suspense fallback={<div role="status">Загрузка…</div>}>
        <Inner {...(props as any)} />
      </Suspense>
    )
  }
}
