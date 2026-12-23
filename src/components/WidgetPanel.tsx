import { useState } from "react"
import { Download, RefreshCw, Unplug } from "lucide-react"

interface WidgetPanelProps {
  disabled: boolean
  enabled: boolean
  onConnect: () => Promise<void>
  onReissue: () => Promise<void>
  onDisable: () => Promise<void>
}

// Виджет задач Pogodel (0.6.43): Muninn публикует зашифрованный
// фид открытых задач, Pogodel читает его по своему токену и
// шлёт отметки обратно через очередь Inbox. Мастер-пароль в
// виджет не попадает — только отдельный ключ из конфига.
export default function WidgetPanel({
  disabled,
  enabled,
  onConnect,
  onReissue,
  onDisable
}: WidgetPanelProps) {
  const [busy, setBusy] = useState("")
  const [status, setStatus] = useState("")

  async function run(kind: string, action: () => Promise<void>, done: string) {
    setBusy(kind)
    setStatus("")
    try {
      await action()
      setStatus(done)
    } catch (err) {
      setStatus(
        err instanceof Error ? err.message : "Не удалось выполнить действие.")
    } finally {
      setBusy("")
    }
  }

  return (
    <div className="api-panel">
      <p className="muted">
        Pogodel показывает открытые задачи Muninn на рабочем столе.
        Задачи уходят на сервер только зашифрованными отдельным ключом
        виджета, сервер их не читает. Чек-листы из папок «Импорт» и
        «Шаблоны» в виджет не попадают никогда, даже если в разделе
        «Задачи» включён показ чек-листов из импорта.
      </p>
      <p className="muted">
        Честно о свежести: задачи в виджете обновляются, когда Muninn
        открыт и синхронизировался; отметка «сделано» из виджета
        применится при следующем открытии Muninn.
      </p>

      {!enabled ? (
        <div className="row wrap">
          <button
            type="button"
            className="primary"
            disabled={disabled || Boolean(busy)}
            onClick={() => void run(
              "connect", onConnect,
              "Строка подключения скопирована в буфер обмена — " +
              "вставьте её в Pogodel. Если буфер недоступен, Muninn " +
              "покажет строку для ручного копирования.")}
          >
            <Download size={15} />
            {busy === "connect" ? "Подключение…" : "Подключить Pogodel"}
          </button>
        </div>
      ) : (
        <>
          <p className="muted">
            Виджет подключён. Строка подключения с токеном и ключом показывается
            только при подключении и перевыпуске: потеряли её —
            перевыпустите доступ, старая строка при этом перестанет
            работать.
          </p>
          <div className="row wrap">
            <button
              type="button"
              className="outlined"
              disabled={disabled || Boolean(busy)}
              onClick={() => void run(
                "reissue", onReissue,
                "Новая строка подключения скопирована в буфер обмена, " +
                "прежняя больше не работает. Вставьте новую в Pogodel.")}
            >
              <RefreshCw size={15} className={busy === "reissue" ? "spin" : ""} />
              {busy === "reissue" ? "Перевыпуск…" : "Перевыпустить (новый токен и ключ)"}
            </button>
            <button
              type="button"
              className="outlined"
              disabled={disabled || Boolean(busy)}
              onClick={() => void run(
                "disable", onDisable,
                "Виджет отключён: токен отозван, фид на сервере удалён.")}
            >
              <Unplug size={15} />
              {busy === "disable" ? "Отключение…" : "Отключить виджет"}
            </button>
          </div>
        </>
      )}

      {status && <p className="muted">{status}</p>}
    </div>
  )
}
