import React from "react"
import ReactDOM from "react-dom/client"

import App from "./App"
import SingleTabGate from "./components/SingleTabGate"
import CloudAccess from "./components/CloudAccess"
import UpdateBanner from "./components/UpdateBanner"
import { ConfirmDialogHost } from "./components/ConfirmDialog"
import { ErrorBoundary } from "./components/ErrorBoundary"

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
