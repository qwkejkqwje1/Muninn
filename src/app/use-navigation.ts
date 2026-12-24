import { useState, useDeferredValue, useRef } from "react"
import { type Page, readStartPage } from "./pages"

// Где мы: раздел, папка, поиск и ссылки на них для обработчиков.
export function useNavigation() {
  const [page, setPage] = useState<Page>(readStartPage)

  const [query, setQuery] = useState("")
  const deferredQuery = useDeferredValue(query)
  const [folder, setFolder] = useState("")

  const pageRef = useRef(page)
  pageRef.current = page
  const folderRef = useRef(folder)
  folderRef.current = folder

  const searchRef = useRef<HTMLInputElement>(null)

  return {
    page,
    setPage,
    query,
    setQuery,
    deferredQuery,
    folder,
    setFolder,
    pageRef,
    folderRef,
    searchRef
  }
}
