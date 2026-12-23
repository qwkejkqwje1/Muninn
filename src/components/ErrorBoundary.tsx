import { Component, type ReactNode } from "react"

export class ErrorBoundary extends Component<
  { children: ReactNode },
  { message: string | null }
> {
  state = { message: null }

  static getDerivedStateFromError(error: unknown) {
    return {
      message: error instanceof Error ? error.message : "Неизвестная ошибка"
    }
  }

  render() {
    if (this.state.message === null) return this.props.children
    return (
      <main role="alert" style={{ maxWidth: 480, margin: "15vh auto", padding: 24 }}>
        <h1>Не удалось показать экран</h1>
        <p>Уже сохранённые заметки не удалены. Обновите страницу.</p>
        <p style={{ color: "var(--muted)" }}>{this.state.message}</p>
        <button type="button" className="primary" onClick={() => location.reload()}>
          Обновить
        </button>
      </main>
    )
  }
}
