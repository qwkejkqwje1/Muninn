import type {
  ConflictChoice,
  ConflictChoices,
  NoteConflict
} from "../core/merge"
import { noteTitle, type Note } from "../core/models"
import { stripTaskMarkers } from "../core/tasks"

function dateTime(value: number) {
  return new Date(value).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short"
  })
}

function Version({
  label,
  note,
  deviceName
}: {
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
      <p>{stripTaskMarkers(note.body).slice(0, 280)}</p>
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
              <Version label="Моя" note={conflict.local} />
              <Version
                label="С другого устройства"
                note={conflict.remote}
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
