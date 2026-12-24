import { SavedSearches } from "../../components/SavedSearches"
import type { WorkspaceModel } from "../use-workspace"

// Ошибки, повреждённые заметки, сохранённые поиски, состояние синхронизации.
export default function StatusBanners({ app }: { app: WorkspaceModel }) {
  const {
    error, setError, session, vault, query, setQuery, change, pendingOffer,
    busy, retryPending, conflict, showConflicts, setShowConflicts
  } = app

  const statusBanners = (
    <>
      {error && (
        <div className="error">
          <span>{error}</span>
          <button onClick={() => setError("")} aria-label="Закрыть">×</button>
        </div>
      )}
      {!!session.v2?.damaged?.length && (
        <div className="sync-banner">
          <span>Не открылись заметки: {session.v2.damaged.length}. Ссылки на них сохранены, в экспорт и копию они не попадут.</span>
        </div>
      )}
      <SavedSearches
        searches={vault.searches ?? []}
        query={query}
        onPick={setQuery}
        onChange={searches => void change(v => ({ ...v, searches })).catch(() => {})}
      />

      {pendingOffer > 0 && (
        <div className="sync-banner">
          <span>Неотправленные изменения с прошлого запуска: {pendingOffer}.</span>
          <button className="primary" disabled={busy} onClick={() => void retryPending()}>
            Отправить
          </button>
        </div>
      )}
      {conflict && !showConflicts && (
        <div className="sync-banner">
          <span>Конфликт синхронизации ({conflict.result.conflicts.length}).</span>
          <button className="primary" disabled={busy} onClick={() => setShowConflicts(true)}>
            Решить
          </button>
        </div>
      )}
    </>
  )

  return statusBanners
}
