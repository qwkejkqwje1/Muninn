import { useState, useEffect } from "react"
import { useRailGestures, useListKeys } from "../components/shortcuts"
import type { ImageData } from "../core/models"
import { loadEditor } from "./lazy-views"

// Каркас экрана: шторка, боковая панель, две панели или сетка.
export function useLayout() {
  const [drawer, setDrawer] = useState(false)
  const [railMini, setRailMini] = useState(() => localStorage.getItem("muninn.railMini") === "1")
  useEffect(() => {
    localStorage.setItem("muninn.railMini", railMini ? "1" : "0")
  }, [railMini])
  useRailGestures(setRailMini, setDrawer)
  useListKeys()

  // Редактор догружается в простое, чтобы первая заметка открылась сразу.
  useEffect(() => {
    // В режиме экономии трафика редактор загрузится при открытии.
    const saving = (navigator as { connection?: { saveData?: boolean } })
      .connection?.saveData
    const timer = setTimeout(() => {
      if (!saving) void loadEditor().catch(() => {})
    }, 1500)
    return () => clearTimeout(timer)
  }, [])

  const [foldersOpen, setFoldersOpen] = useState(true)

  const [settingsTab, setSettingsTab] = useState<
    "general" | "storage" | "sync" | "security"
  >("general")
  const [notesLayout, setNotesLayout] = useState<"split" | "grid">(() => {
    const v = localStorage.getItem("muninn.notesLayout")
    return v === "split" ? "split" : "grid"
  })
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true
  )

  useEffect(() => {
    localStorage.setItem("muninn.notesLayout", notesLayout)
  }, [notesLayout])

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)")
    const onChange = () => setIsDesktop(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  const [gallery, setGallery] = useState<{
    images: ImageData[]
    index: number
  } | null>(null)

  return {
    drawer,
    setDrawer,
    railMini,
    setRailMini,
    foldersOpen,
    setFoldersOpen,
    settingsTab,
    setSettingsTab,
    notesLayout,
    setNotesLayout,
    isDesktop,
    gallery,
    setGallery
  }
}
