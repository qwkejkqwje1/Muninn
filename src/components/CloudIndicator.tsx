import { useSyncExternalStore } from "react"

import {
  Cloud,
  CloudOff,
  CloudUpload,
  TriangleAlert,
  LoaderCircle
} from "lucide-react"

import {
  getCloudStatus,
  subscribeCloudStatus
} from "../core/cloud-client"

export default function CloudIndicator() {
  const status = useSyncExternalStore(
    subscribeCloudStatus,
    getCloudStatus
  )

  const states = {
    disconnected: {
      label: "Сервер отключён",
      icon: CloudOff,
      className: "inactive"
    },

    connecting: {
      label: "Подключение…",
      icon: LoaderCircle,
      className: "loading"
    },

    connected: {
      label: "Облако подключено",
      icon: Cloud,
      className: "connected"
    },

    saving: {
      label: "Сохранение в облако…",
      icon: CloudUpload,
      className: "loading"
    },

    saved: {
      label: "Сохранено в облаке",
      icon: Cloud,
      className: "success"
    },

    offline: {
      label: "Нет подключения",
      icon: CloudOff,
      className: "warning"
    },

    conflict: {
      label: "Конфликт изменений",
      icon: TriangleAlert,
      className: "warning"
    },

    error: {
      label: "Ошибка сохранения",
      icon: TriangleAlert,
      className: "error-state"
    }
  }

  const current = states[status]

  const Icon = current.icon

  return (
    <div
      className={
        "cloud-indicator " +
        current.className
      }
      role="status"
      aria-live="polite"
    >
      <Icon size={16} />

      <span>
        {current.label}
      </span>
    </div>
  )
}
