import { useEffect, useRef } from "react"

// Адреса разделов: #/tasks, #/archive, #/folder/Работа/Проекты.
// Часть после # не уходит на сервер, но остаётся в истории браузера.
const PAGES = ["home", "cards", "feed", "tasks", "favorites", "archive", "trash", "settings", "links", "graph"]

export function parseRoute(hash: string): { page: string; folder: string } | null {
  const [page, ...rest] = hash.replace(/^#\/?/, "").split("/")
  try {
    if (page === "folder" && rest.length) {
      return { page: "cards", folder: rest.map(decodeURIComponent).join("/") }
    }
  } catch {
    return null
  }
  return PAGES.includes(page) ? { page, folder: "" } : null
}

export const buildRoute = (page: string, folder: string) =>
  page === "cards" && folder
    ? "#/folder/" + folder.split("/").map(encodeURIComponent).join("/")
    : "#/" + page

export function useHashRoute(
  page: string, folder: string, open: (page: string, folder: string) => void
) {
  const latest = useRef(open)
  latest.current = open
  const ready = useRef(false)

  useEffect(() => {
    const apply = () => {
      const route = parseRoute(location.hash)
      if (route) latest.current(route.page, route.folder)
    }
    apply()
    addEventListener("popstate", apply)
    addEventListener("hashchange", apply)
    return () => {
      removeEventListener("popstate", apply)
      removeEventListener("hashchange", apply)
    }
  }, [])

  useEffect(() => {
    // Первый проход не перетирает адрес, по которому пришли.
    if (!ready.current) {
      ready.current = true
      if (parseRoute(location.hash)) return
      history.replaceState(null, "", buildRoute(page, folder))
      return
    }
    const next = buildRoute(page, folder)
    if (location.hash !== next) history.pushState(null, "", next)
  }, [page, folder])
}
