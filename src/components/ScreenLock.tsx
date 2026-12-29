import { useState } from "react"
import { Eye, LockKeyhole } from "lucide-react"

// 1.0.32 (В3): экранная блокировка доверенного устройства.
// hidden — содержимое скрыто до нажатия; pin — до ввода PIN.
export default function ScreenLock({
  mode,
  onShow,
  onUnlockPin
}: {
  mode: "hidden" | "pin"
  onShow: () => void
  onUnlockPin: (pin: string) => Promise<boolean>
}) {
  const [pin, setPin] = useState("")
  const [error, setError] = useState("")

  return (
    <div className="screen-lock" role="dialog" aria-label="Экран заблокирован">
      <div className="gate-box">
        <h1>Muninn</h1>
        {mode === "hidden" ? (
          <>
            <p className="muted">Содержимое скрыто.</p>
            <button type="button" className="primary" onClick={onShow}>
              <Eye size={15} /> Показать
            </button>
          </>
        ) : (
          <form onSubmit={async e => {
            e.preventDefault()
            if (await onUnlockPin(pin)) {
              setPin("")
              setError("")
            } else {
              setError("Неверный PIN.")
            }
          }}>
            <p className="muted">Введите PIN, чтобы продолжить.</p>
            <input type="password" inputMode="numeric" autoFocus
              autoComplete="off" placeholder="PIN" value={pin}
              onChange={e => setPin(e.target.value)} />
            {error && <p className="danger">{error}</p>}
            <button type="submit" className="primary">
              <LockKeyhole size={15} /> Разблокировать
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
