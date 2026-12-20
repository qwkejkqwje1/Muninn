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

export interface SyncInfo {
  kind: "synced" | "pending" | "conflict" | "offline" | "error"
  generation?: number
  at?: number
  changed?: number
}

export default function CloudIndicator({
  sync
}: {
  sync?: SyncInfo
}) {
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

  // Честный статус синхронизации Huginn поверх транспортного
  // статуса облака: очередь и конфликты важнее «сохранено».
  const syncStates = sync ? {
    synced: {
      label:
        "Синхронизировано" +
        (sync.generation ? " · generation " + sync.generation : "") +
        (sync.at
          ? " · " + new Date(sync.at).toLocaleTimeString("ru-RU", {
              hour: "2-digit",
              minute: "2-digit"
            })
          : ""),
      icon: Cloud,
      className: "success"
    },
    pending: {
      label:
        "Есть неотправленные изменения" +
        (sync.changed ? ": " + sync.changed : ""),
      icon: CloudUpload,
      className: "warning"
    },
    conflict: {
      label: "Конфликт: нужно решение",
      icon: TriangleAlert,
      className: "warning"
    },
    offline: {
      label: "Нет сети · изменения в очереди",
      icon: CloudOff,
      className: "warning"
    },
    error: {
      label: "Ошибка доступа к серверу",
      icon: TriangleAlert,
      className: "error-state"
    }
  } : null

  const current =
    status === "saving" || status === "connecting"
      ? states[status]
      : syncStates?.[sync!.kind] ?? states[status]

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
      <Icon
        size={16}
        className={current.className === "loading" ? "spin" : undefined}
      />

      <span>
        {current.label}
      </span>
    </div>
  )
}
