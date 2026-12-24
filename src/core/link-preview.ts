// Превью ссылок на устройстве: настройка, запрос к своему серверу и
// зашифрованный кэш. Выключено, пока владелец не включит: для превью
// адрес ссылки должен уйти на сервер.
import { openDB, type IDBPDatabase } from "idb"
import { useEffect, useState, useSyncExternalStore } from "react"
import { currentCloudToken } from "./cloud-client"
import { vaultKey } from "./lazy-thumb"
import { linkifyText } from "./linkify"
import { decryptObject, encryptObject } from "./vault-v2"

export interface LinkPreview {
  title: string
  // data:-URL маленькой картинки: CSP не пускает чужие адреса.
  image?: string
}

const SETTING = "muninn.linkPreviews"
const KIND = "link-preview"
const listeners = new Set<() => void>()

function enabled(): boolean {
  try {
    return localStorage.getItem(SETTING) === "1"
  } catch {
    return false
  }
}

export function setLinkPreviews(on: boolean) {
  try {
    localStorage.setItem(SETTING, on ? "1" : "0")
  } catch {
    // настройка действует до перезагрузки
  }
  listeners.forEach(notify => notify())
}

export const useLinkPreviewsEnabled = () => useSyncExternalStore(
  notify => {
    listeners.add(notify)
    return () => { listeners.delete(notify) }
  },
  enabled
)

// Ссылки из текста заметки: без повторов, по порядку.
export function noteLinks(body: string, limit = 3): string[] {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!?\[[^\]]*\]\(muninn-img:[^)]+\)/gi, "")
  const found = new Set<string>()
  for (const segment of linkifyText(text)) {
    if (segment.type === "link") found.add(segment.href)
    if (found.size >= limit) break
  }
  return [...found]
}

// Заметка, в которой нет ничего, кроме одной ссылки.
export function isOnlyLink(body: string): boolean {
  const rest = linkifyText(body.replace(/<!--[\s\S]*?-->/g, "").trim())
  return rest.filter(s => s.type === "link").length === 1 &&
    rest.every(s => s.type === "link" || !s.text.replace(/[<>]/g, "").trim())
}

export function linkLabel(href: string): { host: string; path: string } {
  try {
    const url = new URL(href)
    const tail = url.pathname + url.search
    let path = tail === "/" ? "" : tail
    try { path = decodeURI(path) } catch { /* как есть */ }
    return { host: url.hostname.replace(/^www\./, ""), path }
  } catch {
    return { host: href, path: "" }
  }
}

// Адреса с секретами (сброс пароля, приглашения) на сервер не уходят.
export function safeToSend(href: string): boolean {
  try {
    const url = new URL(href)
    if (url.username || url.password) return false
    return !/(token|key|secret|passw|code|sig|auth|session)[^=&#]*=/i
      .test(url.search + url.hash)
  } catch {
    return false
  }
}

let database: Promise<IDBPDatabase> | null = null
const db = () => database ??= openDB("muninn-link-previews", 1, {
  upgrade(next) { next.createObjectStore("items") }
})

export async function clearLinkPreviews(): Promise<void> {
  memory.clear()
  if (typeof indexedDB === "undefined") return
  await (await db()).clear("items").catch(() => {})
}

async function cacheId(href: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(href))
  return Array.from(new Uint8Array(hash),
    b => b.toString(16).padStart(2, "0")).join("")
}

async function shrink(base: string, type: string): Promise<string | undefined> {
  try {
    const bytes = Uint8Array.from(atob(base), c => c.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type }))
    const scale = Math.min(1, 200 / Math.min(bitmap.width, bitmap.height))
    const canvas = document.createElement("canvas")
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext("2d")!.drawImage(
      bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return canvas.toDataURL("image/webp", .8)
  } catch {
    return undefined
  }
}

async function load(href: string): Promise<LinkPreview | null> {
  const key = vaultKey()
  if (!key) return null
  const id = await cacheId(href)
  try {
    const stored = await (await db()).get("items", id)
    if (stored) {
      return JSON.parse(new TextDecoder().decode(
        await decryptObject(key, id, KIND, stored))) as LinkPreview
    }
  } catch {
    // кэш недоступен — спросим сервер
  }
  const token = currentCloudToken()
  if (!token || !safeToSend(href)) return null
  // Мимо общего request(): сбой превью не должен менять индикатор
  // синхронизации.
  const response = await fetch("/api/v1/link-preview", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    credentials: "omit",
    cache: "no-store",
    body: JSON.stringify({ url: href })
  })
  const found = response.ok ? (await response.json()).preview : null
  if (!found?.title) return null
  const preview: LinkPreview = {
    title: String(found.title),
    image: found.image
      ? await shrink(found.image, found.imageType) : undefined
  }
  try {
    await (await db()).put("items", await encryptObject(
      key, id, KIND, new TextEncoder().encode(JSON.stringify(preview))), id)
  } catch {
    // без кэша
  }
  return preview
}

const memory = new Map<string, Promise<LinkPreview | null>>()
let active = 0
const waiting: (() => void)[] = []

function preview(href: string): Promise<LinkPreview | null> {
  let result = memory.get(href)
  if (!result) {
    result = (async () => {
      // Не больше трёх запросов одновременно.
      while (active >= 3) await new Promise<void>(r => waiting.push(r))
      active++
      try {
        return await load(href)
      } catch {
        memory.delete(href) // нет сети: повторить при следующем показе
        return null
      } finally {
        active--
        waiting.shift()?.()
      }
    })()
    memory.set(href, result)
  }
  return result
}

export function useLinkPreview(href: string): LinkPreview | null {
  const on = useLinkPreviewsEnabled()
  const [state, setState] =
    useState<{ href: string; value: LinkPreview | null }>()
  useEffect(() => {
    if (!on) return
    let alive = true
    void preview(href).then(value => {
      if (alive) setState({ href, value })
    })
    return () => { alive = false }
  }, [href, on])
  return on && state?.href === href ? state.value : null
}
