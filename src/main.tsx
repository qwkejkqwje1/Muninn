import React from "react"
import ReactDOM from "react-dom/client"

import App from "./App"
import CloudAccess from "./components/CloudAccess"
import UpdateBanner from "./components/UpdateBanner"

import "@fontsource-variable/manrope"
import "@fontsource/lora/latin-400.css"
import "@fontsource/lora/cyrillic-400.css"
import "@fontsource/lora/latin-500.css"
import "@fontsource/lora/cyrillic-500.css"
import "@fontsource/lora/latin-600.css"
import "@fontsource/lora/cyrillic-600.css"
import "./style.css"

ReactDOM.createRoot(
  document.getElementById("root")!
).render(
  <React.StrictMode>
    <CloudAccess>
      <App />
    </CloudAccess>
    <UpdateBanner />
  </React.StrictMode>
)
