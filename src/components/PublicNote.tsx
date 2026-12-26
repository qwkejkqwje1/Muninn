import { useEffect, useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  fetchPublicSnapshot, type PublicSnapshotPayload
} from "../core/external"

// Публичный снимок заметки по ссылке /?public=<id>#<ключ>. Ключ во
// фрагменте: браузер его на сервер не отправляет, расшифровка здесь.
// Markdown без сырого HTML (react-markdown по умолчанию), внешние
// картинки режет CSP, ссылки — noopener noreferrer.
export default function PublicNote({ id, keyText }: {
  id: string
  keyText: string
}) {
  const [snapshot, setSnapshot] = useState<PublicSnapshotPayload | null>(null)
  const [expiresAt, setExpiresAt] = useState(0)
  const [error, setError] = useState("")

  useEffect(() => {
    let cancelled = false
    fetchPublicSnapshot(id, keyText)
      .then(result => {
        if (cancelled) return
        setSnapshot(result.snapshot)
        setExpiresAt(result.expiresAt)
      })
      .catch((failure: unknown) => {
        if (!cancelled) {
          setError(failure instanceof Error
            ? failure.message
            : "Снимок не найден или отозван.")
        }
      })
    return () => { cancelled = true }
  }, [id, keyText])

  if (error) {
    return (
      <main className="gate">
        <div>
          <h1>Muninn</h1>
          <p>{error}</p>
        </div>
      </main>
    )
  }
  if (!snapshot) {
    return <main className="gate">Загрузка снимка…</main>
  }
  return (
    <main className="public-note">
      <article className="panel public-note-card">
        <h1>{snapshot.title || "Без названия"}</h1>
        <p className="muted">
          Снимок заметки из Muninn ·{" "}
          {new Date(snapshot.createdAt).toLocaleDateString("ru-RU")}
          {expiresAt
            ? " · ссылка действует до " +
              new Date(expiresAt).toLocaleDateString("ru-RU")
            : ""}
        </p>
        {snapshot.images.map((image, index) => (
          <img
            key={index}
            className="public-note-image"
            alt={image.name}
            src={"data:" + image.type + ";base64," + image.data}
          />
        ))}
        <div className="markdown-body">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              a: ({ href, children }) => (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              ),
              img: () => null
            }}
          >
            {snapshot.body}
          </ReactMarkdown>
        </div>
      </article>
    </main>
  )
}
