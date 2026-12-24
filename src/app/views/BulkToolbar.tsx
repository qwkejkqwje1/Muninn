import { RotateCcw, Trash2, Pin, Archive } from "lucide-react"
import type { WorkspaceModel } from "../use-workspace"

// Панель массовых действий над выбранными заметками.
export default function BulkToolbar({ app }: { app: WorkspaceModel }) {
  const {
    selectMode, bulk, busy, selection, page, bulkApply, bulkDeleteForever,
    folders, bulkTag, setBulkTag, bulkAddTag
  } = app

  const bulkToolbar = selectMode ? (
    <div className="bulk-bar" role="toolbar" aria-label="Массовые действия">
      <strong>Выбрано: {bulk.count}</strong>
      <button
        disabled={busy || !selection.length}
        onClick={() => bulk.selectAll(selection.map(n => n.id))}
      >
        Все
      </button>
      <button disabled={busy || !bulk.count} onClick={bulk.clear}>
        Сброс
      </button>
      <span className="bulk-sep" />
      {page === "trash" ? (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: false }))}
          >
            <RotateCcw size={14} /> Вернуть
          </button>
          <button
            className="danger"
            disabled={busy || !bulk.count}
            onClick={bulkDeleteForever}
          >
            <Trash2 size={14} /> Навсегда
          </button>
        </>
      ) : page === "archive" ? (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ archived: false }))}
          >
            <RotateCcw size={14} /> Из архива
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: true }))}
          >
            <Trash2 size={14} /> В корзину
          </button>
        </>
      ) : (
        <>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ pinned: true }))}
          >
            <Pin size={14} /> Закрепить
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ archived: true }))}
          >
            <Archive size={14} /> Архив
          </button>
          <button
            disabled={busy || !bulk.count}
            onClick={() => bulkApply(() => ({ deleted: true }))}
          >
            <Trash2 size={14} /> Корзина
          </button>
        </>
      )}
      {page !== "trash" && (
        <>
          <span className="bulk-sep" />
          <label className="bulk-field">
            Папка
            <select
              disabled={busy || !bulk.count}
              value=""
              onChange={e => {
                if (e.target.value) bulkApply(() => ({ folder: e.target.value }))
              }}
            >
              <option value="">—</option>
              {[...new Set(["Входящие", ...folders])].map(f => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </label>
          <span className="bulk-tag">
            <input
              disabled={busy || !bulk.count}
              value={bulkTag}
              placeholder="тег"
              autoComplete="off"
              spellCheck={false}
              onChange={e => setBulkTag(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") bulkAddTag() }}
            />
            <button
              disabled={busy || !bulk.count || !bulkTag.trim()}
              onClick={bulkAddTag}
            >
              + Тег
            </button>
          </span>
        </>
      )}
    </div>
  ) : null

  return bulkToolbar
}
