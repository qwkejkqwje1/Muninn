import { useEffect, useMemo, useState } from "react"
import { History, LoaderCircle, RotateCcw, X } from "lucide-react"

import type { Session } from "../core/crypto"
import type { Note } from "../core/models"
import type { VersionEntry } from "../core/history"
import { diffLines, diffStats } from "../core/diff"
import { loadNoteVersion } from "../core/vault-v2"

// Панель истории версий заметки. Версии расшифровываются только
// на устройстве; восстановление меняет черновик (текст, заголовок,
// теги, картинки и файлы версии), а обычное автосохранение
// превращает это в новую версию.
// Текущее состояние перед этим уходит в историю, откат обратим.

function when(at: number): string {
  return new Date(at).toLocaleString("ru-RU", {
    day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit"
  })
}

export default function HistoryPanel({
  session, current, entries, onRestore, onClose
}: {
  session: Session
  current: Note
  entries: VersionEntry[]
  onRestore: (version: Note) => void
  onClose: () => void
}) {
  const ordered = useMemo(
    () => [...entries].sort((a, b) => b.at - a.at), [entries])
  const [selected, setSelected] = useState<VersionEntry | null>(
    ordered[0] ?? null)
  const [version, setVersion] = useState<Note | null>(null)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!selected) return
    let active = true
    setVersion(null)
    setError("")
    loadNoteVersion(session, selected)
      .then(note => { if (active) setVersion(note) })
      .catch(() => {
        if (active) {
          setError(
            "Версию не удалось прочитать: объект отсутствует или повреждён.")
        }
      })
    return () => { active = false }
  }, [session, selected])

  const lines = useMemo(
    () => version ? diffLines(version.body, current.body) : [],
    [version, current.body])
  const stats = diffStats(lines)

  return (
    <div className="overlay" onClick={onClose}>
      <section
        className="history-panel"
        role="dialog"
        aria-label="История версий"
        onClick={e => e.stopPropagation()}
      >
        <div className="row">
          <History size={18} />
          <strong>История версий</strong>
          <div className="spacer" />
          <button onClick={onClose} aria-label="Закрыть">
            <X size={20} />
          </button>
        </div>

        {ordered.length === 0 ? (
          <p className="muted">
            Пока нет сохранённых версий. Версия появляется, когда
            заметка изменена после паузы в 10 минут, плюс контрольные
            точки в долгой работе. Хранится до 30 версий на заметку.
          </p>
        ) : (
          <div className="history-body">
            <ul className="history-list">
              {ordered.map(entry => (
                <li key={entry.objectId}>
                  <button
                    className={
                      selected?.objectId === entry.objectId
                        ? "nav-active" : ""}
                    onClick={() => setSelected(entry)}
                  >
                    {when(entry.at)}
                  </button>
                </li>
              ))}
            </ul>

            <div className="history-view">
              {error && <p className="error">{error}</p>}
              {!error && !version && (
                <p className="muted">
                  <LoaderCircle size={14} className="spin" />{" "}
                  Расшифровка…
                </p>
              )}
              {version && (
                <>
                  <p className="muted">
                    Сравнение этой версии с текущим текстом:
                    {" "}<span className="diff-add-label">
                      +{stats.added}</span>{" "}
                    <span className="diff-del-label">
                      −{stats.removed}</span> строк
                    {version.title !== current.title &&
                      <> · заголовок был: «{version.title || "—"}»</>}
                  </p>
                  <pre className="diff">
                    {lines.map((line, i) => (
                      <div key={i} className={"diff-" + line.type}>
                        {(line.type === "add" ? "+ "
                          : line.type === "del" ? "− " : "  ") +
                          line.text}
                      </div>
                    ))}
                  </pre>
                  <p className="muted">
                    «−» — было в версии, «+» — есть сейчас. Картинки
                    при восстановлении не меняются.
                  </p>
                  <button
                    className="primary"
                    onClick={() => onRestore(version)}
                  >
                    <RotateCcw size={16} />
                    Восстановить эту версию
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
