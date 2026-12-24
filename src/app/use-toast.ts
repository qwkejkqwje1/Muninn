import { useState, useEffect } from "react"
import type { Note } from "../core/models"

// Короткое уведомление с отменой или переходом к заметке.
export function useToast() {
  const [toast, setToast] =
    useState<{ text: string; note?: Note; undo?: () => void } | null>(null)

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 7000)
    return () => window.clearTimeout(timer)
  }, [toast])

  return {
    toast,
    setToast
  }
}
