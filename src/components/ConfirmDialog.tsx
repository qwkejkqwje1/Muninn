import { useEffect, useRef, useSyncExternalStore } from "react"

// Свои диалоги вместо нативных confirm/alert/prompt (0.10):
// нативные блокируют вкладку, не стилизуются под темы и на телефоне
// выглядят чужими. API императивный и асинхронный, очередь — чтобы
// два запроса подряд не потеряли первый.

export interface ConfirmOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
}

interface DialogRequest {
  id: number
  kind: "confirm" | "alert" | "copy"
  title: string
  message: string
  confirmLabel: string
  cancelLabel: string
  danger: boolean
  copyText?: string
  resolve: (value: boolean) => void
}

let queue: DialogRequest[] = []
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function current(): DialogRequest | null {
  return queue[0] ?? null
}

function enqueue(request: Omit<DialogRequest, "id" | "resolve">): Promise<boolean> {
  return new Promise(resolve => {
    queue = [...queue, { ...request, id: nextId++, resolve }]
    emit()
  })
}

export function confirmDialog(
  options: ConfirmOptions | string
): Promise<boolean> {
  const opts = typeof options === "string" ? { message: options } : options
  return enqueue({
    kind: "confirm",
    title: opts.title ?? "Подтверждение",
    message: opts.message,
    confirmLabel: opts.confirmLabel ?? "Продолжить",
    cancelLabel: opts.cancelLabel ?? "Отмена",
    danger: opts.danger ?? false
  })
}

export function alertDialog(message: string, title = "Muninn"): Promise<boolean> {
  return enqueue({
    kind: "alert",
    title,
    message,
    confirmLabel: "Понятно",
    cancelLabel: "Закрыть",
    danger: false
  })
}

// Замена prompt() для ручного копирования, когда буфер обмена недоступен.
export function copyTextDialog(title: string, text: string): Promise<boolean> {
  return enqueue({
    kind: "copy",
    title,
    message: "Скопируйте текст вручную:",
    confirmLabel: "Готово",
    cancelLabel: "Закрыть",
    danger: false,
    copyText: text
  })
}

function settle(request: DialogRequest, value: boolean) {
  queue = queue.filter(item => item.id !== request.id)
  emit()
  request.resolve(value)
}

export function ConfirmDialogHost() {
  const request = useSyncExternalStore(subscribe, current, current)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const copyRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!request) return
    // Опасное действие не должно срабатывать от случайного Enter:
    // фокус на отмене. Обычное подтверждение — на основной кнопке.
    if (request.kind === "copy") {
      copyRef.current?.focus()
      copyRef.current?.select()
    } else if (request.danger) {
      cancelRef.current?.focus()
    } else {
      confirmRef.current?.focus()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        settle(request, false)
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [request])

  if (!request) return null

  return (
    <div
      className="overlay confirm-overlay"
      onClick={event => {
        if (event.target === event.currentTarget) settle(request, false)
      }}
    >
      <div
        className="panel confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        <h2 id="confirm-dialog-title">{request.title}</h2>
        <p id="confirm-dialog-message" className="confirm-dialog-message">
          {request.message}
        </p>
        {request.kind === "copy" && (
          <textarea
            ref={copyRef}
            className="confirm-dialog-copy"
            readOnly
            rows={4}
            value={request.copyText ?? ""}
            aria-label={request.title}
            onFocus={event => event.currentTarget.select()}
          />
        )}
        <div className="confirm-dialog-actions">
          {request.kind === "confirm" && (
            <button
              ref={cancelRef}
              type="button"
              onClick={() => settle(request, false)}
            >
              {request.cancelLabel}
            </button>
          )}
          <button
            ref={confirmRef}
            type="button"
            className={request.danger ? "danger" : "primary"}
            onClick={() => settle(request, true)}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
