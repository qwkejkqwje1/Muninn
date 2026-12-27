import { useEffect, useRef, useState } from "react"
import { Check, Copy, Share2, Trash2, X } from "lucide-react"
import { loadAttachment } from "../core/attachment-cache"
import { deletePublicSnapshot } from "../core/cloud-client"
import type { Session } from "../core/crypto"
import {
  forgetPublicLink, publishNoteSnapshot, type PublicLinkRecord
} from "../core/external"
import { noteTitle, type Note } from "../core/models"

// 1.0.2: простое «Поделиться» из редактора и карточки заметки.
// Публикация — та же publishNoteSnapshot, что и в настройках
// (ExternalPanel остаётся списком и отзывом всех ссылок); здесь
// только короткий сценарий: срок, картинки, создать, скопировать.
export interface ShareDialogDeps {
  publish?: typeof publishNoteSnapshot
  revoke?: (id: string) => Promise<void>
}

export default function ShareDialog({ note, session, onClose, deps }: {
  note: Note
  session?: Session
  onClose: () => void
  deps?: ShareDialogDeps
}) {
  const [ttlDays, setTtlDays] = useState(30)
  const [includeImages, setIncludeImages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const [record, setRecord] =
    useState<(PublicLinkRecord & { skippedImages: number }) | null>(null)
  const [revoked, setRevoked] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const linkRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [onClose])

  useEffect(() => {
    if (record && !revoked) {
      linkRef.current?.focus()
      linkRef.current?.select()
    }
  }, [record, revoked])

  async function create() {
    setBusy(true)
    setError("")
    try {
      const publish = deps?.publish ?? publishNoteSnapshot
      const created = await publish(note, {
        ttlDays,
        includeImages,
        origin: window.location.origin,
        loadImage: session
          ? image => loadAttachment(session, image) : undefined
      })
      setRecord(created)
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : "Не удалось создать ссылку. Проверьте связь и попробуйте ещё раз.")
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!record) return
    try {
      await navigator.clipboard.writeText(record.url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      linkRef.current?.focus()
      linkRef.current?.select()
      setError("Не удалось скопировать автоматически — ссылка выделена, скопируйте вручную.")
    }
  }

  async function share() {
    if (!record) return
    try {
      await navigator.share({ title: record.title, url: record.url })
    } catch {
      // Пользователь закрыл системный лист — это не ошибка.
    }
  }

  async function revoke() {
    if (!record) return
    setBusy(true)
    setError("")
    try {
      if (deps?.revoke) await deps.revoke(record.id)
      else {
        await deletePublicSnapshot(record.id)
        forgetPublicLink(record.id)
      }
      setRevoked(true)
    } catch (cause) {
      setError(cause instanceof Error
        ? cause.message
        : "Не удалось отозвать ссылку. Проверьте связь и попробуйте ещё раз.")
    } finally {
      setBusy(false)
    }
  }

  const canShare = typeof navigator !== "undefined" &&
    typeof navigator.share === "function"

  return (
    <div
      className="overlay confirm-overlay"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="panel confirm-dialog share-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-dialog-title"
      >
        <div className="share-dialog-head">
          <h2 id="share-dialog-title">Поделиться заметкой</h2>
          <button
            ref={closeRef}
            type="button"
            aria-label="Закрыть"
            title="Закрыть (Esc)"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <p className="confirm-dialog-message">
          «{noteTitle(note)}» — публикуется снимок, а не живая заметка:
          правки после публикации по ссылке не появятся. Прочитает
          любой, у кого есть ссылка целиком. Файлы не публикуются,
          ссылку можно отозвать в любой момент.
        </p>

        {!record && (
          <>
            <div className="share-dialog-options">
              <label>
                Срок ссылки{" "}
                <select
                  aria-label="Срок ссылки"
                  value={ttlDays}
                  onChange={e => setTtlDays(Number(e.target.value))}
                >
                  <option value={1}>1 день</option>
                  <option value={7}>7 дней</option>
                  <option value={30}>30 дней</option>
                  <option value={365}>1 год</option>
                </select>
              </label>
              {note.images.length > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={includeImages}
                    onChange={e => setIncludeImages(e.target.checked)}
                  />{" "}
                  Включить картинки ({note.images.length})
                </label>
              )}
            </div>
            {error && <p className="share-dialog-error" role="alert">{error}</p>}
            <div className="confirm-dialog-actions">
              <button type="button" onClick={onClose}>Отмена</button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void create()}
              >
                {busy ? "Создаю…" : "Создать ссылку"}
              </button>
            </div>
          </>
        )}

        {record && !revoked && (
          <>
            <p className="confirm-dialog-message">
              Ссылка готова, действует до{" "}
              {new Date(record.expiresAt).toLocaleDateString("ru-RU")}.
              {record.skippedImages
                ? " Не удалось включить картинок: " +
                  record.skippedImages + "."
                : ""}
            </p>
            <input
              ref={linkRef}
              className="share-dialog-link"
              readOnly
              value={record.url}
              aria-label="Ссылка на заметку"
              onFocus={event => event.currentTarget.select()}
            />
            {error && <p className="share-dialog-error" role="alert">{error}</p>}
            <div className="confirm-dialog-actions share-dialog-actions">
              <button
                type="button"
                className="outlined"
                disabled={busy}
                onClick={() => void revoke()}
              >
                <Trash2 size={15} /> Отозвать
              </button>
              {canShare && (
                <button type="button" onClick={() => void share()}>
                  <Share2 size={15} /> Поделиться…
                </button>
              )}
              <button
                type="button"
                className="primary"
                onClick={() => void copy()}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />}
                {copied ? "Скопировано" : "Скопировать"}
              </button>
            </div>
          </>
        )}

        {record && revoked && (
          <>
            <p className="confirm-dialog-message">
              Ссылка отозвана: снимок удалён с сервера, открыть её
              больше нельзя.
            </p>
            <div className="confirm-dialog-actions">
              <button type="button" className="primary" onClick={onClose}>
                Готово
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
