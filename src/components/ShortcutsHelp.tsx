import { X } from "lucide-react"

// Экран помощи по клавишам (0.8): только реальные сочетания из кода.
const GROUPS: { title: string; rows: [string, string][] }[] = [
  {
    title: "Везде",
    rows: [
      ["Ctrl+K", "Командная палитра и поиск заметок"],
      ["/", "Фильтр текущего списка"],
      ["N", "Новая заметка"],
      ["?", "Этот экран помощи"],
      ["Ctrl+\\", "Свернуть/развернуть боковую панель"],
      ["Alt+← / Alt+→", "Назад / вперёд по заметкам"],
      ["↑ ↓ ← →", "Перемещение по карточкам списка"],
      ["Enter", "Открыть выбранную карточку или пункт палитры"],
      ["Esc", "Закрыть диалог, палитру или редактор"]
    ]
  },
  {
    title: "Редактор",
    rows: [
      ["Ctrl+S", "Сохранить сейчас (автосейв и так включён)"],
      ["Ctrl+F", "Поиск по тексту заметки"],
      ["Ctrl+клик по [[ссылке]]", "Открыть связанную заметку"]
    ]
  },
  {
    title: "Быстрый ввод",
    rows: [
      ["Ctrl+Enter", "Сохранить заметку/задачу"],
      ["Enter", "Новая строка чеклиста"]
    ]
  },
  {
    title: "Поиск",
    rows: [
      ["#тег", "Только заметки с тегом (и вложенными)"],
      ["в:папка", "Только заметки папки"],
      ["has:task / has:image / has:link", "С задачами / картинками / ссылками"],
      ["is:inbox", "Входящие без раздела"],
      ["color:amber", "По цвету карточки"]
    ]
  }
]

export default function ShortcutsHelp({ close }: { close: () => void }) {
  return (
    <div className="overlay" onClick={e => {
      if (e.target === e.currentTarget) close()
    }}>
      <section className="panel shortcuts-panel" role="dialog"
        aria-label="Клавиши и поиск">
        <header className="calendar-head">
          <strong>Клавиши и поиск</strong>
          <span className="spacer" />
          <button type="button" aria-label="Закрыть" onClick={close}>
            <X size={16} />
          </button>
        </header>
        {GROUPS.map(group => (
          <div key={group.title}>
            <h3>{group.title}</h3>
            <table className="shortcuts-table">
              <tbody>
                {group.rows.map(([keys, what]) => (
                  <tr key={keys}>
                    <td><kbd>{keys}</kbd></td>
                    <td>{what}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </section>
    </div>
  )
}
