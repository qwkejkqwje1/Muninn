import { useCallback, useEffect, useMemo, useState } from "react"
import { Copy, Check, Link2, Trash2 } from "lucide-react"
import { loadAttachment } from "../core/attachment-cache"
import {
  deleteAiGrant, deletePublicSnapshot, listAiGrants,
  listPublicSnapshots, type AiGrantMeta, type AiJournalEntry,
  type PublicSnapshotMeta
} from "../core/cloud-client"
import type { Session } from "../core/crypto"
import {
  aiGrantRegistry, clipperBookmarklet, forgetAiGrant, forgetPublicLink,
  issueAiGrant, publicLinkRegistry, publishNoteSnapshot, selectAiNotes,
  type AiScopeKind
} from "../core/external"
import { noteTitle, type Note } from "../core/models"
import { confirmDialog } from "./ConfirmDialog"

// 1.0 внешний контур: публичные снимки, AI-доступ scoped-ключом и
// клиппер. Всё шифруется на этом устройстве; сервер видит только
// шифротексты, хэш AI-токена и даты.
export default function ExternalPanel({ notes, session, disabled }: {
  notes: Note[]
  session?: Session
  disabled: boolean
}) {
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState("")

  const [noteQuery, setNoteQuery] = useState("")
  const [noteId, setNoteId] = useState("")
  const [publicTtl, setPublicTtl] = useState(30)
  const [includeImages, setIncludeImages] = useState(false)
  const [publicLinks, setPublicLinks] = useState(publicLinkRegistry)
  const [serverSnapshots, setServerSnapshots] =
    useState<PublicSnapshotMeta[]>([])

  const [aiLabel, setAiLabel] = useState("")
  const [aiKind, setAiKind] = useState<AiScopeKind>("folder")
  const [aiValue, setAiValue] = useState("")
  const [aiTtl, setAiTtl] = useState(30)
  const [aiSecrets, setAiSecrets] =
    useState<{ token: string; packageKey: string; id: string } | null>(null)
  const [aiGrants, setAiGrants] = useState<AiGrantMeta[]>([])
  const [aiJournal, setAiJournal] = useState<AiJournalEntry[]>([])
  const [aiLocal, setAiLocal] = useState(aiGrantRegistry)

  const liveNotes = useMemo(
    () => notes.filter(note => !note.deleted), [notes])
  const noteOptions = useMemo(() => {
    const query = noteQuery.trim().toLowerCase()
    return liveNotes
      .filter(note => !query ||
        noteTitle(note).toLowerCase().includes(query))
      .slice(0, 50)
  }, [liveNotes, noteQuery])
  const selectedNote = liveNotes.find(note => note.id === noteId)

  const folders = useMemo(
    () => [...new Set(liveNotes.map(note => note.folder).filter(Boolean))]
      .sort(), [liveNotes])
  const tags = useMemo(
    () => [...new Set(liveNotes.flatMap(note => note.tags))].sort(), [liveNotes])
  const aiSelected = useMemo(
    () => selectAiNotes(notes, { kind: aiKind, value: aiValue }),
    [notes, aiKind, aiValue])

  const refresh = useCallback(async () => {
    try {
      const [snapshots, grants] = await Promise.all([
        listPublicSnapshots(), listAiGrants()
      ])
      setServerSnapshots(snapshots)
      setAiGrants(grants.grants)
      setAiJournal(grants.journal)
    } catch {
      // Списки подтянутся при следующем открытии настроек.
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  async function copy(text: string, mark: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(mark)
      window.setTimeout(() => setCopied(""), 2000)
    } catch {
      setStatus("Не удалось скопировать в буфер обмена.")
    }
  }

  async function publish() {
    if (!selectedNote) return
    const ok = await confirmDialog({
      title: "Опубликовать снимок?",
      message:
        "Снимок заметки «" + noteTitle(selectedNote) + "» увидят все, " +
        "у кого есть ссылка. Правки оригинала наружу не попадут. " +
        (includeImages
          ? "Картинки заметки войдут в снимок. "
          : "Картинки и файлы в снимок не попадут. ") +
        "Ссылку можно отозвать, но уже сохранённые копии не вернуть.",
      confirmLabel: "Опубликовать снимок"
    })
    if (!ok) return
    setBusy(true)
    setStatus("")
    try {
      const record = await publishNoteSnapshot(selectedNote, {
        ttlDays: publicTtl,
        includeImages,
        origin: window.location.origin,
        loadImage: session
          ? image => loadAttachment(session, image) : undefined
      })
      setPublicLinks(publicLinkRegistry())
      await refresh()
      setStatus(
        "Снимок опубликован до " +
        new Date(record.expiresAt).toLocaleDateString("ru-RU") + "." +
        (record.skippedImages
          ? " Не удалось включить картинок: " + record.skippedImages + "."
          : ""))
      await copy(record.url, "public-" + record.id)
    } catch (error) {
      setStatus(error instanceof Error
        ? error.message : "Не удалось опубликовать снимок.")
    } finally {
      setBusy(false)
    }
  }

  async function revokePublic(id: string) {
    setBusy(true)
    try {
      await deletePublicSnapshot(id)
      forgetPublicLink(id)
      setPublicLinks(publicLinkRegistry())
      await refresh()
      setStatus("Ссылка отозвана: снимок удалён с сервера.")
    } catch (error) {
      setStatus(error instanceof Error
        ? error.message : "Не удалось отозвать ссылку.")
    } finally {
      setBusy(false)
    }
  }

  async function issueAi() {
    if (!aiSelected.length) return
    const scopeText = aiKind === "tasks"
      ? "только строки открытых задач из заметок с ними " +
        "(текст заметок целиком не отдаётся)"
      : (aiKind === "folder" ? "папка «" : "тег #") + aiValue.trim() +
        (aiKind === "folder" ? "»" : "")
    const ok = await confirmDialog({
      title: "Выдать AI-доступ?",
      message:
        "В пакет попадут " + aiSelected.length + " заметок (" + scopeText +
        "), только текст без картинок и файлов. Пакет зашифрован " +
        "отдельным ключом: прочитать его сможет только тот, кому вы " +
        "сами передадите токен и ключ пакета. Muninn текст внешним " +
        "сервисам не отправляет. Отозвать доступ можно в любой момент, " +
        "чтения пакета записываются в журнал.",
      confirmLabel: "Выдать доступ"
    })
    if (!ok) return
    setBusy(true)
    setStatus("")
    setAiSecrets(null)
    try {
      const issued = await issueAiGrant(notes,
        { kind: aiKind, value: aiValue }, { ttlDays: aiTtl, label: aiLabel })
      setAiSecrets({
        token: issued.token, packageKey: issued.packageKey, id: issued.id
      })
      setAiLocal(aiGrantRegistry())
      await refresh()
      setStatus(
        "AI-доступ выдан до " +
        new Date(issued.expiresAt).toLocaleDateString("ru-RU") +
        ". Токен и ключ пакета показываются один раз.")
    } catch (error) {
      setStatus(error instanceof Error
        ? error.message : "Не удалось выдать AI-доступ.")
    } finally {
      setBusy(false)
    }
  }

  async function revokeAi(id: string) {
    setBusy(true)
    try {
      await deleteAiGrant(id)
      forgetAiGrant(id)
      setAiLocal(aiGrantRegistry())
      if (aiSecrets?.id === id) setAiSecrets(null)
      await refresh()
      setStatus("AI-доступ отозван: пакет удалён с сервера.")
    } catch (error) {
      setStatus(error instanceof Error
        ? error.message : "Не удалось отозвать AI-доступ.")
    } finally {
      setBusy(false)
    }
  }

  const bookmarklet = clipperBookmarklet(window.location.origin)
  const localIds = new Set(publicLinks.map(row => row.id))
  const orphanSnapshots = serverSnapshots.filter(row => !localIds.has(row.id))
  const aiLocalById = new Map(aiLocal.map(row => [row.id, row]))

  return (
    <div className="api-panel">
      <div>
        <strong>Публичная заметка по ссылке</strong>
        <p className="muted">
          Публикуется снимок, а не живая заметка. Снимок зашифрован
          отдельным ключом, ключ только во фрагменте ссылки и на сервер
          не попадает. Картинки — только по явному выбору, файлы не
          публикуются.
        </p>
        <div className="row wrap">
          <input
            className="flex"
            value={noteQuery}
            placeholder="Найти заметку…"
            onChange={e => setNoteQuery(e.target.value)}
          />
          <select
            className="flex"
            aria-label="Заметка для публикации"
            value={noteId}
            onChange={e => setNoteId(e.target.value)}
          >
            <option value="">Выберите заметку</option>
            {noteOptions.map(note => (
              <option key={note.id} value={note.id}>
                {noteTitle(note)}
              </option>
            ))}
          </select>
          <select
            aria-label="Срок ссылки"
            value={publicTtl}
            onChange={e => setPublicTtl(Number(e.target.value))}
          >
            <option value={1}>1 день</option>
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
            <option value={365}>1 год</option>
          </select>
        </div>
        <label>
          <input
            type="checkbox"
            checked={includeImages}
            onChange={e => setIncludeImages(e.target.checked)}
          />{" "}
          Включить картинки заметки в снимок
        </label>
        <div className="row wrap">
          <button
            type="button"
            className="primary"
            disabled={disabled || busy || !selectedNote}
            onClick={() => void publish()}
          >
            <Link2 size={15} /> Опубликовать снимок
          </button>
        </div>
        {publicLinks.map(row => (
          <div className="row wrap" key={row.id}>
            <span className="flex">
              {row.title} · до{" "}
              {new Date(row.expiresAt).toLocaleDateString("ru-RU")}
            </span>
            <button type="button" onClick={() => void copy(row.url, "public-" + row.id)}>
              {copied === "public-" + row.id
                ? <Check size={14} /> : <Copy size={14} />} Ссылка
            </button>
            <button
              type="button"
              className="outlined"
              disabled={busy}
              onClick={() => void revokePublic(row.id)}
            >
              <Trash2 size={14} /> Отозвать
            </button>
          </div>
        ))}
        {orphanSnapshots.map(row => (
          <div className="row wrap" key={row.id}>
            <span className="flex muted">
              Снимок с другого устройства · до{" "}
              {new Date(row.expiresAt).toLocaleDateString("ru-RU")}
            </span>
            <button
              type="button"
              className="outlined"
              disabled={busy}
              onClick={() => void revokePublic(row.id)}
            >
              <Trash2 size={14} /> Отозвать
            </button>
          </div>
        ))}
      </div>

      <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <strong>AI-доступ scoped-ключом</strong>
        <p className="muted">
          Выбранный объём шифруется отдельным ключом пакета. Внешний
          шлюз читает пакет по токену <code>mai_…</code> и расшифровывает
          ключом пакета, который сервер не видит. Это снимок на момент
          выдачи, а не живой доступ к хранилищу.
        </p>
        <div className="row wrap">
          <input
            className="flex"
            value={aiLabel}
            maxLength={80}
            placeholder="Подпись (например, локальный шлюз)"
            onChange={e => setAiLabel(e.target.value)}
          />
          <select
            aria-label="Область AI-доступа"
            value={aiKind}
            onChange={e => setAiKind(e.target.value as AiScopeKind)}
          >
            <option value="folder">Папка</option>
            <option value="tag">Тег</option>
            <option value="tasks">Открытые задачи</option>
          </select>
          {aiKind !== "tasks" && (
            <>
              <input
                className="flex"
                value={aiValue}
                list="muninn-ai-scope-values"
                placeholder={aiKind === "folder" ? "Папка" : "Тег без #"}
                onChange={e => setAiValue(e.target.value)}
              />
              <datalist id="muninn-ai-scope-values">
                {(aiKind === "folder" ? folders : tags).map(value => (
                  <option key={value} value={value} />
                ))}
              </datalist>
            </>
          )}
          <select
            aria-label="Срок AI-доступа"
            value={aiTtl}
            onChange={e => setAiTtl(Number(e.target.value))}
          >
            <option value={1}>1 день</option>
            <option value={7}>7 дней</option>
            <option value={30}>30 дней</option>
            <option value={365}>1 год</option>
          </select>
        </div>
        <p className="muted">
          В пакет попадут заметок: {aiSelected.length}
          {aiSelected.length
            ? " — " + aiSelected.slice(0, 5).map(noteTitle).join(", ") +
              (aiSelected.length > 5 ? " и ещё " + (aiSelected.length - 5) : "")
            : ""}
        </p>
        <div className="row wrap">
          <button
            type="button"
            className="primary"
            disabled={disabled || busy || !aiSelected.length}
            onClick={() => void issueAi()}
          >
            Выдать AI-доступ
          </button>
        </div>
        {aiSecrets && (
          <div className="api-token-box">
            <strong>Сохраните сейчас, второй раз не покажется:</strong>
            <p className="muted">Токен доступа (чтение пакета):</p>
            <code className="recovery">{aiSecrets.token}</code>
            <div className="row wrap">
              <button type="button" onClick={() => void copy(aiSecrets.token, "ai-token")}>
                {copied === "ai-token" ? <Check size={14} /> : <Copy size={14} />}
                Копировать токен
              </button>
            </div>
            <p className="muted">Ключ пакета (расшифровка, сервер его не знает):</p>
            <code className="recovery">{aiSecrets.packageKey}</code>
            <div className="row wrap">
              <button type="button" onClick={() => void copy(aiSecrets.packageKey, "ai-key")}>
                {copied === "ai-key" ? <Check size={14} /> : <Copy size={14} />}
                Копировать ключ
              </button>
            </div>
            <p className="muted">
              Шлюз: GET {window.location.origin}/api/v1/ai/package с
              заголовком Authorization: Bearer &lt;токен&gt;, затем
              AES-256-GCM ключом пакета, AAD «muninn-ai-v1:{aiSecrets.id}».
            </p>
          </div>
        )}
        {aiGrants.map(grant => {
          const local = aiLocalById.get(grant.id)
          return (
            <div className="row wrap" key={grant.id}>
              <span className="flex">
                {local
                  ? local.label + " · " +
                    (local.scope.kind === "tasks"
                      ? "открытые задачи"
                      : local.scope.kind + " " + local.scope.value)
                  : "Выдача с другого устройства"}
                {" "}· заметок: {grant.noteCount} · до{" "}
                {new Date(grant.expiresAt).toLocaleDateString("ru-RU")}
                {grant.lastReadAt
                  ? " · читали " +
                    new Date(grant.lastReadAt).toLocaleString("ru-RU")
                  : " · ещё не читали"}
              </span>
              <button
                type="button"
                className="outlined"
                disabled={busy}
                onClick={() => void revokeAi(grant.id)}
              >
                <Trash2 size={14} /> Отозвать
              </button>
            </div>
          )
        })}
        {aiJournal.length > 0 && (
          <details className="import-details">
            <summary>Журнал AI-доступа</summary>
            {aiJournal.slice(0, 20).map((entry, index) => (
              <p className="muted" key={index}>
                {new Date(entry.at).toLocaleString("ru-RU")} ·{" "}
                {entry.event === "issued" ? "выдан"
                  : entry.event === "read" ? "пакет прочитан"
                  : entry.event === "revoked" ? "отозван" : entry.event}
                {" "}· {aiLocalById.get(entry.grantId)?.label ?? entry.grantId.slice(0, 8)}
              </p>
            ))}
          </details>
        )}
      </div>

      <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
        <strong>Клиппер</strong>
        <p className="muted">
          Перетащите ссылку «В Muninn» в панель закладок. На любой
          странице она откроет Muninn с заголовком, выделенным текстом и
          адресом; заметка создастся после входа, на сервер открытый
          текст не уходит. На телефоне работает «Поделиться» в Muninn.
        </p>
        <div className="row wrap">
          <a className="outlined" href={bookmarklet}>В Muninn</a>
          <button type="button" onClick={() => void copy(bookmarklet, "clipper")}>
            {copied === "clipper" ? <Check size={14} /> : <Copy size={14} />}
            Копировать букмарклет
          </button>
        </div>
      </div>

      {status && <p className="muted">{status}</p>}
    </div>
  )
}
