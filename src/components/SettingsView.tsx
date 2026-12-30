import { APP_VERSION } from "../core/version"
import { backupReminderText } from "../core/backup-reminder"
import { setLinkPreviews, useLinkPreviewsEnabled } from "../core/link-preview"
import { ocrEnabled, setOcrEnabled } from "../core/ocr"
import {
  getImageQuality, IMAGE_QUALITY_LABELS, setImageQuality,
  type ImageQuality
} from "../core/image-processing"
import { useState } from "react"
import {
  Download,
  KeyRound,
  LockKeyhole,
  Trash2,
  Sliders,
  Database,
  RefreshCw,
  ShieldCheck
} from "lucide-react"
import { pageSchema, type Note, type StartPage } from "../core/models"
import { formatBytes } from "../core/storage-usage"
import {
  deleteDevice, disconnectCloud, type CloudStorageStats
} from "../core/cloud-client"
import { confirmDialog } from "./ConfirmDialog"
import { deviceIdentity as thisDevice } from "../core/devices"
import { clearTrust } from "../core/trust"
import {
  clearPin, loadPinRecord, setPin, setPinLockMinutes
} from "../core/pin-lock"
import { StorageMeter } from "./StorageMeter"
import { UsagePanel } from "./UsagePanel"
import BackendsPanel from "./BackendsPanel"
import GcReportPanel from "./GcReportPanel"
import RestorePointsPanel from "./RestorePointsPanel"
import type { GcReport } from "../core/gc-report"
import ImportPanel from "./ImportPanel"
import BackupCheckPanel from "./BackupCheckPanel"
import ApiAccessPanel from "./ApiAccessPanel"
import ExternalPanel from "./ExternalPanel"
import type { Session } from "../core/crypto"
import WidgetPanel from "./WidgetPanel"
import CloudIndicator, { type SyncInfo } from "./CloudIndicator"
import DevicesPanel from "./DevicesPanel"
import DiagLogPanel from "./DiagLogPanel"

export type SettingsTab = "general" | "storage" | "sync" | "security"

export interface SettingsViewProps {
  tab: SettingsTab
  onTab: (tab: SettingsTab) => void
  theme: string
  setTheme: (t: string) => void
  start: StartPage
  setStart: (p: StartPage) => void
  notesLayout: "split" | "grid"
  setNotesLayout: (l: "split" | "grid") => void
  editorNumbers: boolean
  setEditorNumbers: (v: boolean) => void
  editorFont: number
  setEditorFont: (v: number) => void
  dailyFormat: string
  setDailyFormat: (v: string) => void
  showTemplates: boolean
  setShowTemplates: (v: boolean) => void
  trusted: boolean
  minutes: number
  setMinutes: (m: number) => void
  lock: () => void | Promise<void>
  // 1.0.32 (В3): экранная блокировка доверенного устройства.
  setScreenLock: (v: "none" | "hidden" | "pin") => void
  pinMinutes: number
  setPinMinutes: (m: number) => void
  setError: (msg: string) => void
  busy: boolean
  cloudStats: CloudStorageStats | null
  size: number
  notes: Note[]
  imagesCount: number
  imagesBytes: number
  trashBytes: number
  dataTask: string
  makeBackup: () => Promise<void>
  verifyVault: () => Promise<void>
  makeExport: () => Promise<void>
  onImport: (added: Note[]) => Promise<void>
  importFolderCount: number
  emptyNoteCount: number
  onCleanImportFolders: () => void
  onTrashEmptyNotes: () => void
  reportGarbage: () => Promise<GcReport>
  collectGarbage: () => Promise<void>
  cleanupMessage: string
  autoGcEnabled: boolean
  setAutoGcEnabled: (v: boolean) => void
  syncInfo: SyncInfo
  revision: number
  kdf: "PBKDF2-SHA256" | "Argon2id"
  inboxPublicPem?: string
  session?: Session
  onEnableSealedInbox: () => Promise<string>
  pullInbox: () => Promise<number>
  inboxStuck?: import("../core/cloud-client").StuckInboxItem[]
  onDeleteStuckInbox?: () => Promise<number>
  widgetEnabled?: boolean
  onConnectWidget?: () => Promise<void>
  onReissueWidget?: () => Promise<void>
  onDisableWidget?: () => Promise<void>
  onRekey: (
    oldPass: string,
    newPass: string,
    rotateRecovery: boolean,
    fullKeyRotation?: boolean,
    revokeAccess?: boolean
  ) => Promise<string | undefined>
}

const TABS: { id: SettingsTab; label: string; icon: typeof Sliders }[] = [
  { id: "general", label: "Общее", icon: Sliders },
  { id: "storage", label: "Данные и облако", icon: Database },
  { id: "sync", label: "Синхронизация и API", icon: RefreshCw },
  { id: "security", label: "Безопасность", icon: ShieldCheck }
]

export default function SettingsView(props: SettingsViewProps) {
  const [pinDraft, setPinDraft] = useState("")
  const [pinSet, setPinSet] = useState(() => Boolean(loadPinRecord()))
  const [pinMsg, setPinMsg] = useState("")
  const linkPreviews = useLinkPreviewsEnabled()
  const [imageQuality, setImageQualityState] =
    useState<ImageQuality>(getImageQuality)
  const [showRekey, setShowRekey] = useState(false)
  const [oldPass, setOldPass] = useState("")
  const [newPass, setNewPass] = useState("")
  const [newPass2, setNewPass2] = useState("")
  const [rotateRec, setRotateRec] = useState(false)
  const [fullRotate, setFullRotate] = useState(false)
  const [revokeAccess, setRevokeAccess] = useState(false)
  const [rekeyBusy, setRekeyBusy] = useState(false)
  const [rekeyMsg, setRekeyMsg] = useState("")
  const [freshRecovery, setFreshRecovery] = useState("")

  async function submitRekey(e: React.FormEvent) {
    e.preventDefault()
    setRekeyMsg("")
    setFreshRecovery("")
    if (newPass.length < 12) {
      setRekeyMsg("Новый пароль должен быть не короче 12 символов.")
      return
    }
    if (newPass !== newPass2) {
      setRekeyMsg("Новые пароли не совпадают.")
      return
    }
    // 1.0.6: отзыв при ротации теперь полный — подтверждаем явно.
    if (fullRotate && revokeAccess && !(await confirmDialog({
      title: "Отозвать весь доступ",
      message:
        "Вместе с ротацией ключа будут отозваны все доверенные " +
        "устройства, виджет задач, публичные ссылки и AI-доступы, " +
        "а ключи виджета и sealed inbox сменятся: виджет и " +
        "букмарклет-клиппер придётся подключить заново. " +
        "Ссылки и AI-пакеты перестанут открываться, это устройство " +
        "выйдет из доверенных, синхронизация остановится до " +
        "повторного входа с ключом сервера. Продолжить?",
      confirmLabel: "Ротировать и отозвать",
      danger: true
    }))) return
    setRekeyBusy(true)
    try {
      const recovery = await props.onRekey(
        oldPass, newPass, rotateRec, fullRotate,
        fullRotate && revokeAccess)
      setOldPass("")
      setNewPass("")
      setNewPass2("")
      setRotateRec(false)
      setFullRotate(false)
      setRevokeAccess(false)
      setRekeyMsg(
        fullRotate
          ? "Хранилище полностью перешифровано новым ключом (Argon2id)." +
            (revokeAccess
              ? " Устройства, виджет, публичные ссылки и AI-доступы " +
                "отозваны; сохраните ключ восстановления и войдите " +
                "заново с ключом сервера."
              : "")
          : "Мастер-пароль обновлён в облаке (Argon2id)."
      )
      if (recovery) setFreshRecovery(recovery)
    } catch (err) {
      setRekeyMsg(
        err instanceof Error ? err.message : "Не удалось сменить мастер-пароль."
      )
    } finally {
      setRekeyBusy(false)
    }
  }

  return (
    <div className="settings-shell">
      <div className="settings-header">
        <h1>Настройки</h1>
        <p className="muted">Muninn {APP_VERSION}</p>
        <nav className="tabs-bar" aria-label="Разделы настроек">
          {TABS.map(t => {
            const Icon = t.icon
            return (
              <button
                key={t.id}
                type="button"
                className={props.tab === t.id ? "is-active" : ""}
                onClick={() => props.onTab(t.id)}
              >
                <Icon size={15} />
                {t.label}
              </button>
            )
          })}
        </nav>
      </div>

      {props.tab === "general" && (
        <div className="settings-grid">
          <section className="panel">
            <h3>Превью ссылок</h3>
            <label>
              <input
                type="checkbox"
                checked={linkPreviews}
                onChange={e => setLinkPreviews(e.target.checked)}
              />{" "}
              Показывать заголовок и картинку страницы
            </label>
            <p className="muted">
              Для этого адрес ссылки из заметки уходит на ваш сервер, а он
              открывает страницу. Сайт увидит запрос от сервера. Адреса с
              паролями и токенами не отправляются. Настройка действует на
              этом устройстве.
            </p>
          </section>
          <section className="panel">
            <h3>Текст на картинках</h3>
            <label>
              <input
                type="checkbox"
                defaultChecked={ocrEnabled()}
                onChange={e => setOcrEnabled(e.target.checked)}
              />{" "}
              Искать по тексту на картинках (распознаётся в фоне на этом устройстве)
            </label>
          </section>
          <section className="panel">
            <h3>Качество картинок</h3>
            <label className="setting">
              <span>Новые изображения</span>
              <select
                value={imageQuality}
                onChange={e => {
                  const next = e.target.value as ImageQuality
                  setImageQualityState(next)
                  setImageQuality(next)
                }}
              >
                {(Object.keys(IMAGE_QUALITY_LABELS) as ImageQuality[])
                  .map(value => (
                    <option key={value} value={value}>
                      {IMAGE_QUALITY_LABELS[value]}
                    </option>
                  ))}
              </select>
            </label>
            <p className="muted">
              {imageQuality === "original"
                ? "Оригиналы сохраняются как есть, включая сведения о месте съёмки и другие метаданные. Места в хранилище уйдёт больше."
                : "Картинки сжимаются при загрузке, оригинал не сохраняется. Уже загруженные изображения не меняются."}
              {" "}Настройка действует на этом устройстве и применяется
              при вставке, быстрой заметке и импорте.
            </p>
          </section>
          <section className="panel">
            <h3>Интерфейс</h3>

            <label className="setting">
              <span>Тема</span>
              <select
                value={props.theme}
                onChange={e => props.setTheme(e.target.value)}
              >
                <option value="ember">Graphite (тёмная)</option>
                <option value="paper">Paper (светлая)</option>
                <option value="oled">OLED (чёрная)</option>
              </select>
            </label>

            <label className="setting">
              <span>Режим заметок на ПК</span>
              <select
                value={props.notesLayout}
                onChange={e =>
                  props.setNotesLayout(
                    e.target.value === "grid" ? "grid" : "split"
                  )
                }
              >
                <option value="split">Две панели (список + редактор)</option>
                <option value="grid">Сетка карточек</option>
              </select>
            </label>

            <label className="setting">
              <span>Стартовый экран</span>
              <select
                value={props.start}
                onChange={e => {
                  const p = pageSchema.parse(e.target.value)
                  props.setStart(p)
                  localStorage.setItem("muninn.start", p)
                }}
              >
                <option value="home">Заметки</option>
                <option value="cards">Все заметки</option>
                <option value="tasks">Задачи</option>
                <option value="feed">Лента</option>
              </select>
            </label>
          </section>

          <section className="panel">
            <h3>Редактор и дневник</h3>

            <label className="setting">
              <span>Номера строк</span>
              <input
                type="checkbox"
                checked={props.editorNumbers}
                onChange={e => {
                  props.setEditorNumbers(e.target.checked)
                  localStorage.setItem(
                    "muninn.editorNumbers",
                    e.target.checked ? "1" : "0"
                  )
                }}
              />
            </label>

            <label className="setting">
              <span>Размер шрифта</span>
              <select
                value={props.editorFont}
                onChange={e => {
                  props.setEditorFont(Number(e.target.value))
                  localStorage.setItem("muninn.editorFont", e.target.value)
                }}
              >
                {[13, 15, 17, 19].map(sz => (
                  <option key={sz} value={sz}>
                    {sz} px
                  </option>
                ))}
              </select>
            </label>

            <label className="setting">
              <span>Формат даты дневника</span>
              <select
                value={props.dailyFormat}
                onChange={e => {
                  props.setDailyFormat(e.target.value)
                  localStorage.setItem("muninn.dailyFormat", e.target.value)
                }}
              >
                <option value="YYYY-MM-DD">2026-12-20</option>
                <option value="DD.MM.YYYY">20.12.2026</option>
                <option value="DD-MM-YYYY">20-12-2026</option>
              </select>
            </label>

            <label className="setting">
              <span>Показывать шаблоны в поиске и графе</span>
              <input
                type="checkbox"
                checked={props.showTemplates}
                onChange={e => {
                  props.setShowTemplates(e.target.checked)
                  localStorage.setItem(
                    "muninn.showTemplates",
                    e.target.checked ? "1" : "0"
                  )
                }}
              />
            </label>
          </section>
        </div>
      )}

      {props.tab === "storage" && (
        <div className="settings-stack">
          <section className="panel">
            <h3>Облачное хранилище</h3>
            <StorageMeter
              usedBytes={props.cloudStats?.accountedBytes ?? props.size}
              limitBytes={props.cloudStats?.appBudgetBytes ?? 800_000_000}
              title="Пообъектное E2EE-хранилище"
              description="Заметки и вложения хранятся на сервере отдельными зашифрованными объектами."
            />
            <div className="stats-inline">
              <span>Заметок: <strong>{props.notes.length}</strong></span>
              <span>Фото: <strong>{props.imagesCount}</strong> ({formatBytes(props.imagesBytes)})</span>
              <span>Корзина: <strong>{formatBytes(props.trashBytes)}</strong></span>
            </div>
            {props.cloudStats && (
              <p className="muted">
                В облаке ({props.cloudStats.provider.toUpperCase()}):{" "}
                {formatBytes(props.cloudStats.accountedBytes)} · объектов:{" "}
                {props.cloudStats.objectCount}
                {(props.cloudStats.notesCount || props.cloudStats.attachmentsCount) ? (
                  <>
                    {" "}(заметки: {props.cloudStats.notesCount ?? 0} /{" "}
                    {formatBytes(props.cloudStats.notesBytes ?? 0)}, вложения:{" "}
                    {props.cloudStats.attachmentsCount ?? 0} /{" "}
                    {formatBytes(props.cloudStats.attachmentsBytes ?? 0)})
                  </>
                ) : null}
              </p>
            )}
          </section>

          <section className="panel">
            <BackendsPanel />
            <UsagePanel />
          </section>

          {(props.importFolderCount > 0 || props.emptyNoteCount > 0) && (
            <section className="panel">
              <h3>Разбор после импорта Keep</h3>
              <p className="muted">
                Убирает служебную папку «Импорт/…» (все #теги и ярлыки Keep
                остаются чистыми разделами) и отправляет пустые заметки в корзину.
              </p>
              <div className="row wrap">
                {props.importFolderCount > 0 && (
                  <button
                    type="button"
                    className="outlined"
                    disabled={props.busy}
                    onClick={props.onCleanImportFolders}
                  >
                    Убрать папку «Импорт/…» ({props.importFolderCount})
                  </button>
                )}
                {props.emptyNoteCount > 0 && (
                  <button
                    type="button"
                    className="outlined"
                    disabled={props.busy}
                    onClick={props.onTrashEmptyNotes}
                  >
                    Пустые заметки в корзину ({props.emptyNoteCount})
                  </button>
                )}
              </div>
            </section>
          )}

          <section className="panel">
            <h3>Резервные копии и перенос</h3>
            {props.dataTask && <p className="muted">{props.dataTask}</p>}
            <p className="muted" style={{ margin: "0 0 8px", fontSize: 12.5 }}>
              Базы до 16 МиБ сохраняются в .muninn, более крупные автоматически
              упаковываются в пообъектный зашифрованный .muninn.zip без лимита размера.
            </p>
            <p className="muted" style={{ margin: "0 0 8px", fontSize: 12.5 }}>
              {backupReminderText()}
            </p>
            <div className="row wrap">
              <button onClick={() => void props.verifyVault()}>
                Проверить хранилище
              </button>
              <button
                className="primary"
                disabled={props.busy}
                onClick={() => void props.makeBackup()}
              >
                <Download size={15} />
                Бэкап .muninn (E2EE)
              </button>
              <button
                className="outlined"
                disabled={props.busy}
                onClick={() => void props.makeExport()}
              >
                <Download size={15} />
                Экспорт Obsidian ZIP
              </button>
              <button
                className="outlined"
                disabled={props.busy}
                onClick={() => void props.collectGarbage()}
              >
                <Trash2 size={15} />
                Собрать мусор в облаке
              </button>
            </div>
            <label className="setting">
              <span>
                Авто-чистка мусора
                <small>
                  По умолчанию выключена. Если включить, сама удаляет из
                  облака объекты, которые замечены ненужными больше
                  недели назад: дубли импортов, старые копии после смены
                  ключа. Живые заметки, вложения и история версий не
                  затрагиваются, но удаление необратимо.
                </small>
              </span>
              <input
                type="checkbox"
                checked={props.autoGcEnabled}
                onChange={e => props.setAutoGcEnabled(e.target.checked)}
              />
            </label>
            {props.cleanupMessage && <p className="muted">{props.cleanupMessage}</p>}

            <GcReportPanel build={props.reportGarbage} />

            {props.session && <RestorePointsPanel session={props.session} disabled={props.busy} />}

            <BackupCheckPanel />

            <ImportPanel
              notes={props.notes}
              disabled={props.busy}
              onImport={props.onImport}
            />
          </section>
        </div>
      )}

      {props.tab === "sync" && (
        <div className="settings-stack">
          <section className="panel">
            <h3>Внешний API (быстрое добавление)</h3>
            <ApiAccessPanel
              disabled={props.busy}
              session={props.session}
              onPullNow={props.pullInbox}
              inboxPublicPem={props.inboxPublicPem}
              onEnableSealedInbox={props.onEnableSealedInbox}
              inboxStuck={props.inboxStuck}
              onDeleteStuckInbox={props.onDeleteStuckInbox}
            />
          </section>

          <section className="panel">
            <h3>Внешний контур</h3>
            <ExternalPanel
              notes={props.notes}
              session={props.session}
              disabled={props.busy}
            />
          </section>

          {/* Секция появится, когда App передаст обработчики виджета. */}
          {props.onConnectWidget && (
          <section className="panel">
            <h3>Виджет задач (Pogodel)</h3>
            <WidgetPanel
              disabled={props.busy}
              enabled={!!props.widgetEnabled}
              onConnect={props.onConnectWidget!}
              onReissue={props.onReissueWidget!}
              onDisable={props.onDisableWidget!}
            />
          </section>
          )}

          <section className="panel">
            <h3>Синхронизация и устройства</h3>
            <CloudIndicator sync={props.syncInfo} />
            <p className="muted">
              Ревизия: {props.revision} · Huginn Sync (автослияние и офлайн-очередь).
            </p>
            <DevicesPanel disabled={props.busy} session={props.session} />
          </section>
          <section className="panel">
            <h3>Журнал диагностики</h3>
            <DiagLogPanel />
          </section>
        </div>
      )}

      {props.tab === "security" && (
        <div className="settings-stack">
          <section className="panel">
            <h3>Шифрование и сессия</h3>
            <p className="muted">
              Muninn {APP_VERSION} · AES-256-GCM ·{" "}
              {props.kdf === "Argon2id"
                ? "Argon2id (32 МиБ, memory-hard)"
                : "PBKDF2-SHA256 (600 000 итераций — при смене пароля обновится до Argon2id)"}
              {" "}· Zero-knowledge облако.
            </p>

            {!props.trusted && (
              <label className="setting">
                <span>Автоблокировка по бездействию</span>
                <select
                  value={props.minutes}
                  onChange={e => {
                    props.setMinutes(Number(e.target.value))
                    localStorage.setItem("muninn.lock", e.target.value)
                  }}
                >
                  {[1, 5, 15, 30, 60].map(m => (
                    <option key={m} value={m}>
                      {m} мин.
                    </option>
                  ))}
                </select>
              </label>
            )}

            {props.trusted && (
              <div className="setting">
                <span>PIN-блокировка экрана (необязательно)</span>
                <p className="muted">
                  «Скрыть» прячет содержимое до нажатия, «Заблокировать»
                  требует PIN, «Забыть устройство» отзывает токен.
                  PIN защищает от случайных рук в открытом браузере,
                  а не от того, у кого есть профиль браузера.
                </p>
                <div className="row wrap">
                  <input type="password" inputMode="numeric"
                    autoComplete="off" placeholder="PIN, 4–8 цифр"
                    value={pinDraft}
                    onChange={e => setPinDraft(e.target.value)} />
                  <button type="button" className="outlined"
                    onClick={async () => {
                      try {
                        await setPin(pinDraft)
                        setPinSet(true); setPinDraft("")
                        setPinMsg("PIN задан.")
                      } catch (e) {
                        setPinMsg(e instanceof Error ? e.message : "Ошибка")
                      }
                    }}>{pinSet ? "Сменить PIN" : "Задать PIN"}</button>
                  {pinSet && <button type="button" className="outlined"
                    onClick={() => {
                      clearPin(); setPinSet(false)
                      props.setPinMinutes(0); setPinMsg("PIN убран.")
                    }}>Убрать PIN</button>}
                </div>
                {pinSet && (
                  <label className="setting">
                    <span>Автоблокировка PIN-ом по бездействию</span>
                    <select value={props.pinMinutes}
                      onChange={e => {
                        const v = Number(e.target.value)
                        props.setPinMinutes(v)
                        setPinLockMinutes(v)
                      }}>
                      <option value={0}>Выключена</option>
                      {[1, 5, 15, 30, 60].map(m => (
                        <option key={m} value={m}>{m} мин.</option>
                      ))}
                    </select>
                  </label>
                )}
                {pinMsg && <p className="muted">{pinMsg}</p>}
                <div className="row wrap">
                  <button type="button" className="outlined"
                    onClick={() => props.setScreenLock("hidden")}>
                    Скрыть содержимое</button>
                  <button type="button" className="outlined"
                    disabled={!pinSet}
                    onClick={() => props.setScreenLock("pin")}>
                    Заблокировать PIN-ом</button>
                </div>
              </div>
            )}

            <div className="row wrap">
              <button className="outlined" onClick={() => void props.lock()}>
                <LockKeyhole size={15} />
                {props.trusted ? "Выйти с этого устройства" : "Заблокировать"}
              </button>
              <button
                className="outlined"
                onClick={async () => {
                  await deleteDevice(thisDevice().id).catch(() => {})
                  await clearTrust()
                  // Токен уже отозван на сервере: без disconnect
                  // первый опрос закроет приложение (1.0.6) прямо
                  // здесь, а пользователь сам нажал «забыть».
                  disconnectCloud()
                  props.setError("Устройство забыто: следующий вход с паролями.")
                }}
              >
                Забыть устройство
              </button>
              <button
                type="button"
                className="outlined"
                onClick={() => {
                  setShowRekey(v => !v)
                  setRekeyMsg("")
                  setFreshRecovery("")
                }}
              >
                <KeyRound size={15} />
                Сменить пароль / recovery-ключ
              </button>
            </div>

            {showRekey && (
              <form className="rekey-form" onSubmit={e => void submitRekey(e)}>
                <input
                  type="password"
                  autoComplete="current-password"
                  placeholder="Текущий мастер-пароль"
                  value={oldPass}
                  onChange={e => setOldPass(e.target.value)}
                  required
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="Новый мастер-пароль (мин. 12 символов)"
                  value={newPass}
                  onChange={e => setNewPass(e.target.value)}
                  required
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder="Повторите новый пароль"
                  value={newPass2}
                  onChange={e => setNewPass2(e.target.value)}
                  required
                />
                <label className="import-inline">
                  <input
                    type="checkbox"
                    checked={rotateRec}
                    disabled={fullRotate}
                    onChange={e => setRotateRec(e.target.checked)}
                  />
                  Перевыпустить ключ восстановления
                </label>
                <label className="import-inline">
                  <input
                    type="checkbox"
                    checked={fullRotate}
                    onChange={e => {
                      setFullRotate(e.target.checked)
                      if (e.target.checked) setRotateRec(true)
                    }}
                  />
                  Полная ротация ключа хранилища (перешифровать все заметки и вложения новым ключом)
                </label>
                {fullRotate && (
                  <>
                    <p className="muted">
                      Перед ротацией синхронизируйте все устройства
                      и дождитесь отправки правок с каждого:
                      неотправленные офлайн-правки других устройств
                      новым ключом не прочитаются, восстановить их
                      без старого ключа нельзя и они не применятся
                      (зашифрованная очередь сохранится отдельно
                      как след, заметки придётся проверить вручную).
                    </p>
                    <label className="import-inline">
                      <input
                        type="checkbox"
                        checked={revokeAccess}
                        onChange={e => setRevokeAccess(e.target.checked)}
                      />
                      Отозвать все устройства, виджет, публичные (нужен вход главным ключом сервера, не доверенным устройством),
                      ссылки и AI-доступы (если ключ меняете
                      из-за подозрения на взлом; это устройство
                      тоже выйдет из доверенных, а выданные
                      ссылки и AI-пакеты перестанут открываться)
                    </label>
                  </>
                )}
                <button type="submit" className="primary" disabled={rekeyBusy}>
                  {rekeyBusy
                    ? (fullRotate ? "Перешифровка хранилища…" : "Обновление…")
                    : (fullRotate ? "Перешифровать новым ключом" : "Сохранить новый пароль")}
                </button>
                {rekeyMsg && <p className="muted">{rekeyMsg}</p>}
                {freshRecovery && (
                  <div>
                    <p><strong>Новый ключ восстановления:</strong></p>
                    <code className="recovery">{freshRecovery}</code>
                  </div>
                )}
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
