import type {
  ConflictChoice,
  ConflictChoices,
  NoteConflict
} from "../core/merge"
import { noteTitle, type Note } from "../core/models"
import { diffLines } from "../core/diff"
import { stripTaskMarkers } from "../core/tasks"

function dateTime(value: number) {
  return new Date(value).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short"
  })
}

// Строки, которых нет в другой версии, подсвечиваются.
function Body({ note, other }: { note: Note; other: Note }) {
  const lines = diffLines(
    stripTaskMarkers(other.body), stripTaskMarkers(note.body))
    .filter(line => line.type !== "del")
  const first = lines.findIndex(line => line.type === "add")
  return (
    <pre className="conflict-body">
      {lines.map((line, i) => (
        <div
          key={i}
          className={line.type === "add" ? "is-diff" : undefined}
          ref={i === first
            ? el => { if (el?.parentElement) el.parentElement.scrollTop = el.offsetTop - 40 }
            : undefined}
        >
          {line.text || " "}
        </div>
      ))}
    </pre>
  )
}

function Version({
  label,
  note,
  other,
  deviceName
}: {
  other: Note
  label: string
  note: Note
  deviceName?: string
}) {
  return (
    <div className="conflict-version">
      <strong>{label}</strong>
      <small>
        {dateTime(note.updated)}
        {note.deleted ? " · В корзине" : ""}
        {deviceName ? " · Изменено на: " + deviceName : ""}
      </small>
      <b>{noteTitle(note)}</b>
      <small>
        {"Раздел: " + (note.folder || "—")}
        {note.tags.length ? " · Теги: " + note.tags.join(", ") : ""}
        {note.color !== "default" ? " · Цвет: " + note.color : ""}
        {note.pinned ? " · Закреплена" : ""}
        {note.archived ? " · В архиве" : ""}
        {note.files?.length ? " · Файлов: " + note.files.length : ""}
      </small>
      <Body note={note} other={other} />
      {note.images.length > 0 && (
        <small>Изображений: {note.images.length}</small>
      )}
    </div>
  )
}

// Экран разрешения конфликтов синхронизации. По умолчанию «Обе»:
// ни одна версия не теряется без явного выбора владельца.
export default function Conflicts({
  conflicts,
  choices,
  remoteDeviceName,
  busy,
  onChoice,
  onApply,
  onLater
}: {
  conflicts: NoteConflict[]
  choices: ConflictChoices
  remoteDeviceName?: string
  busy: boolean
  onChoice: (signature: string, choice: ConflictChoice) => void
  onApply: () => void
  onLater: () => void
}) {
  const options: { id: ConflictChoice; label: string }[] = [
    { id: "local", label: "Моя" },
    { id: "remote", label: "С другого устройства" },
    { id: "both", label: "Обе" }
  ]

  return (
    <div className="overlay" role="dialog" aria-modal="true">
      <section className="panel conflict-dialog">
        <h2>Конфликты синхронизации</h2>
        <p className="muted">
          Эти заметки изменены и здесь, и на другом устройстве.
          Выберите, какие версии оставить. Вариант «Обе» сохранит
          вторую версию отдельной копией.
        </p>

        {conflicts.map(conflict => (
          <section className="conflict" key={conflict.signature}>
            <h3>{noteTitle(conflict.local)}</h3>

            <div className="conflict-versions">
              <Version label="Моя" note={conflict.local} other={conflict.remote} />
              <Version
                label="С другого устройства"
                note={conflict.remote}
                other={conflict.local}
                deviceName={remoteDeviceName}
              />
            </div>

            <div className="row wrap">
              {options.map(option => (
                <button
                  key={option.id}
                  disabled={busy}
                  className={
                    (choices[conflict.signature] ?? "both") ===
                    option.id
                      ? "primary"
                      : "outlined"
                  }
                  onClick={() =>
                    onChoice(conflict.signature, option.id)
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </section>
        ))}

        <div className="row wrap">
          <button className="outlined" disabled={busy} onClick={onLater}>
            Позже
          </button>
          <div className="spacer" />
          <button className="primary" disabled={busy} onClick={onApply}>
            Применить
          </button>
        </div>
      </section>
    </div>
  )
}
