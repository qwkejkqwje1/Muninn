import React from "react"
import ReactDOM from "react-dom/client"

import App from "./App"
import SingleTabGate from "./components/SingleTabGate"
import CloudAccess from "./components/CloudAccess"
import UpdateBanner from "./components/UpdateBanner"
import { ConfirmDialogHost } from "./components/ConfirmDialog"
import { ErrorBoundary } from "./components/ErrorBoundary"
import { deferred } from "./components/lazy"
import { CLIP_CHANNEL, parseClipHash } from "./core/clip"

import "@fontsource-variable/manrope"
import "@fontsource/lora/latin-400.css"
import "@fontsource/lora/cyrillic-400.css"
import "@fontsource/lora/latin-500.css"
import "@fontsource/lora/cyrillic-500.css"
import "@fontsource/lora/latin-600.css"
import "@fontsource/lora/cyrillic-600.css"
import "./style.css"

// До первой отрисовки, чтобы не мелькала чужая тема.
const savedTheme = localStorage.getItem("muninn.theme")
if (savedTheme) document.documentElement.dataset.theme = savedTheme

const PublicNote = deferred(() =>
  import("./components/PublicNote").then(m => m.default))

// Публичный снимок /?public=<id>#<ключ> проверяется ДО CloudAccess
// и SingleTabGate: получатель ссылки не обязан иметь ключ сервера
// и доверенное устройство, а вторая вкладка снимок не блокирует.
// Ключ из фрагмента на сервер не уходит.
function publicRoute(): { id: string; keyText: string } | null {
  const id = new URLSearchParams(location.search).get("public")
  const keyText = location.hash.replace(/^#/, "")
  return id && /^[A-Za-z0-9_-]{22}$/.test(id) && keyText &&
    !keyText.includes("=")
    ? { id, keyText } : null
}

function renderApp() {
  ReactDOM.createRoot(
    document.getElementById("root")!
  ).render(
    <React.StrictMode>
      <ErrorBoundary>
        <SingleTabGate>
          <CloudAccess>
            <App />
          </CloudAccess>
        </SingleTabGate>
      </ErrorBoundary>
      <UpdateBanner />
      <ConfirmDialogHost />
    </React.StrictMode>
  )
}

const shared = publicRoute()
const clip = shared ? null : parseClipHash(location.hash)

if (shared) {
  ReactDOM.createRoot(
    document.getElementById("root")!
  ).render(
    <React.StrictMode>
      <ErrorBoundary>
        <PublicNote id={shared.id} keyText={shared.keyText} />
      </ErrorBoundary>
      {/* 1.0.3: публичный маршрут тоже регистрирует SW и проверяет
          обновление. Без этого браузер со старым precache отдавал
          получателю древнюю оболочку (0.1.2) с экраном ключа
          сервера, а новый SW так и сидел в waiting. */}
      <UpdateBanner />
    </React.StrictMode>
  )
} else if (clip && typeof BroadcastChannel !== "undefined") {
  // Клиппер при уже открытом Muninn: передаём вырезку открытой
  // вкладке и закрываемся по её подтверждению, а не упираемся в
  // SingleTabGate. Нет подтверждения за 500 мс — открываемся сами,
  // вырезку подберёт быстрый ввод из фрагмента.
  const channel = new BroadcastChannel(CLIP_CHANNEL)
  const clipId = Math.random().toString(36).slice(2)
  let delivered = false
  channel.onmessage = event => {
    const data = event.data as { type?: string; id?: string }
    if (data?.type === "clip-ack" && data.id === clipId) {
      delivered = true
      channel.close()
      document.getElementById("root")!.innerHTML =
        "<main class=\"gate\">Вырезка отправлена в открытую " +
        "вкладку Muninn. Эту вкладку можно закрыть.</main>"
      window.setTimeout(() => window.close(), 300)
    }
  }
  channel.postMessage({ type: "clip", id: clipId, parts: clip })
  window.setTimeout(() => {
    if (!delivered) {
      channel.close()
      renderApp()
    }
  }, 500)
} else {
  renderApp()
}
