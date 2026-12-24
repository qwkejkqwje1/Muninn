import {
  Home, LayoutGrid, ListChecks, Link2, Star, MessageSquare, Waypoints,
  Archive, Trash2, Settings
} from "lucide-react"
import { type StartPage, pageSchema } from "../core/models"

// Страницы воркспейса и значения, нужные до его первой отрисовки.
export type Page =
  | StartPage
  | "favorites"
  | "archive"
  | "trash"
  | "settings"
  | "links"
  | "graph"

export const navigation = [
  { id: "home", name: "Главная", icon: Home },
  { id: "cards", name: "Все заметки", icon: LayoutGrid },
  { id: "tasks", name: "Задачи", icon: ListChecks },
  { id: "links", name: "Ссылки", icon: Link2 },
  { id: "favorites", name: "Избранное", icon: Star },
  { id: "feed", name: "Лента", icon: MessageSquare },
  { id: "graph", name: "Граф", icon: Waypoints },
  { id: "archive", name: "Архив", icon: Archive },
  { id: "trash", name: "Корзина", icon: Trash2 },
  { id: "settings", name: "Настройки", icon: Settings }
] as const

export const themes = ["ember", "paper", "oled"]

export function readStartPage(): StartPage {
  const parsed = pageSchema.safeParse(
    localStorage.getItem("muninn.start")
  )

  return parsed.success ? parsed.data : "home"
}
