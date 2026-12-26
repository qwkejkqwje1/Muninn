// 1.0 внешний контур на клиенте.
//
// Публичная заметка: снимок шифруется отдельным случайным ключом,
// ключ живёт только во фрагменте ссылки (#…), который браузер на
// сервер не отправляет. Сервер хранит шифротекст и не знает ни
// заголовка, ни текста.
//
// AI-доступ: выбранный объём (папка/тег/задачи) шифруется отдельным
// ключом пакета; внешний шлюз получает токен доступа mai_… (серверу
// известен только его SHA-256) и ключ пакета напрямую от владельца.
// Текст заметок внешним сервисам автоматически не отправляется:
// пакет читает тот, кому владелец сам передал оба секрета, отзыв и
// срок действуют на сервере, чтения пишутся в журнал.
//
// Клиппер: букмарклет открывает Muninn с параметрами share-target
// (title/text/url), заметка создаётся локально после входа. Токенов
// в букмарклете нет, открытый текст на сервер не уходит.

import {
  createAiGrant as apiCreateAiGrant,
  createPublicSnapshot as apiCreatePublicSnapshot
} from "./cloud-client"
import type { ImageData, Note } from "./models"
import { noteTitle } from "./models"
import { extractHashtags } from "./organization/tags"
import { tasksFromNote } from "./tasks"

const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true })

export function base64Url(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384))
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/, "")
}

export function bytesFromBase64Url(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - text.length % 4) % 4)
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0))
}

function randomBytes(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n))
}

async function importAesKey(bytes: Uint8Array): Promise<CryptoKey> {
  if (bytes.length !== 32) throw new Error("Некорректный ключ.")
  return crypto.subtle.importKey(
    "raw", bytes as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"])
}

// payload = base64url(iv || AES-256-GCM(JSON)), AAD привязывает
// шифротекст к конкретному снимку/выдаче: подмена payload между
// записями расшифровку не пройдёт.
export async function encryptJson(
  value: unknown, keyBytes: Uint8Array, aad: string
): Promise<string> {
  const key = await importAesKey(keyBytes)
  const iv = randomBytes(12)
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: iv as BufferSource,
      additionalData: encoder.encode(aad) as BufferSource
    },
    key,
    encoder.encode(JSON.stringify(value)) as BufferSource
  ))
  const packed = new Uint8Array(iv.length + cipher.length)
  packed.set(iv)
  packed.set(cipher, iv.length)
  return base64Url(packed)
}

export async function decryptJson<T>(
  payload: string, keyBytes: Uint8Array, aad: string
): Promise<T> {
  const packed = bytesFromBase64Url(payload)
  if (packed.length < 12 + 16) throw new Error("Повреждённый пакет.")
  const key = await importAesKey(keyBytes)
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: packed.subarray(0, 12) as BufferSource,
      additionalData: encoder.encode(aad) as BufferSource
    },
    key,
    packed.subarray(12) as BufferSource
  )
  return JSON.parse(decoder.decode(plain)) as T
}

// --- Публичный снимок ---

export interface PublicSnapshotPayload {
  v: 1
  title: string
  body: string
  createdAt: number
  images: { name: string; type: string; data: string }[]
}

export interface PublicLinkRecord {
  id: string
  title: string
  url: string
  createdAt: number
  expiresAt: number
}

const PUBLIC_REGISTRY_KEY = "muninn.publicLinks"
const AI_REGISTRY_KEY = "muninn.aiGrants"

function readRegistry<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed as T[] : []
  } catch {
    return []
  }
}

function writeRegistry<T>(key: string, rows: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(rows.slice(0, 200)))
  } catch {
    // Реестр — удобство этого устройства; сам снимок от него не зависит.
  }
}

// Реестр ссылок живёт только на этом устройстве: в нём полная ссылка
// с ключом, поэтому в облако и в хранилище заметок он не попадает.
export function publicLinkRegistry(): PublicLinkRecord[] {
  return readRegistry<PublicLinkRecord>(PUBLIC_REGISTRY_KEY)
    .filter(row => row && typeof row.id === "string")
}

export function rememberPublicLink(record: PublicLinkRecord): void {
  writeRegistry(PUBLIC_REGISTRY_KEY,
    [record, ...publicLinkRegistry().filter(row => row.id !== record.id)])
}

export function forgetPublicLink(id: string): void {
  writeRegistry(PUBLIC_REGISTRY_KEY,
    publicLinkRegistry().filter(row => row.id !== id))
}

export async function publishNoteSnapshot(
  note: Note,
  options: {
    ttlDays: number
    includeImages: boolean
    origin: string
    loadImage?: (image: ImageData) => Promise<ImageData>
    now?: number
  }
): Promise<PublicLinkRecord & { skippedImages: number }> {
  const now = options.now ?? Date.now()
  const images: PublicSnapshotPayload["images"] = []
  let skippedImages = 0
  if (options.includeImages) {
    for (const image of note.images) {
      try {
        const full = image.data ? image
          : options.loadImage ? await options.loadImage(image) : null
        if (full?.data) {
          images.push({ name: image.name, type: image.type, data: full.data })
        } else {
          skippedImages++
        }
      } catch {
        skippedImages++
      }
    }
  }
  const payload: PublicSnapshotPayload = {
    v: 1,
    title: noteTitle(note),
    body: note.body,
    createdAt: now,
    images
  }
  const id = base64Url(randomBytes(16))
  const keyBytes = randomBytes(32)
  const cipher = await encryptJson(payload, keyBytes, "muninn-public-v1:" + id)
  const expiresAt = now + options.ttlDays * 24 * 60 * 60 * 1000
  await apiCreatePublicSnapshot(id, cipher, expiresAt)
  const record: PublicLinkRecord = {
    id,
    title: payload.title,
    url: options.origin + "/?public=" + id + "#" + base64Url(keyBytes),
    createdAt: now,
    expiresAt
  }
  rememberPublicLink(record)
  return { ...record, skippedImages }
}

export async function fetchPublicSnapshot(
  id: string, keyText: string
): Promise<{ snapshot: PublicSnapshotPayload; expiresAt: number }> {
  const response = await fetch("/api/v1/public/" + encodeURIComponent(id), {
    headers: { Accept: "application/json" },
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer"
  })
  const data = await response.json().catch(() => null) as {
    ok?: boolean; payload?: string; expiresAt?: number; message?: string
  } | null
  if (!response.ok || !data?.payload) {
    throw new Error(data?.message || "Снимок не найден или отозван.")
  }
  const snapshot = await decryptJson<PublicSnapshotPayload>(
    data.payload, bytesFromBase64Url(keyText), "muninn-public-v1:" + id)
  if (snapshot.v !== 1 || typeof snapshot.body !== "string") {
    throw new Error("Некорректный снимок.")
  }
  return { snapshot, expiresAt: Number(data.expiresAt ?? 0) }
}

// --- AI-доступ scoped-ключом ---

export type AiScopeKind = "folder" | "tag" | "tasks"

export interface AiScope {
  kind: AiScopeKind
  value: string
}

export interface AiPackagePayload {
  v: 1
  scope: AiScope
  createdAt: number
  notes: {
    title: string
    body: string
    folder: string
    tags: string[]
    created: number
    updated: number
  }[]
}

export interface AiGrantRecord {
  id: string
  label: string
  scope: AiScope
  noteCount: number
  createdAt: number
  expiresAt: number
}

export function aiGrantRegistry(): AiGrantRecord[] {
  return readRegistry<AiGrantRecord>(AI_REGISTRY_KEY)
    .filter(row => row && typeof row.id === "string")
}

export function rememberAiGrant(record: AiGrantRecord): void {
  writeRegistry(AI_REGISTRY_KEY,
    [record, ...aiGrantRegistry().filter(row => row.id !== record.id)])
}

export function forgetAiGrant(id: string): void {
  writeRegistry(AI_REGISTRY_KEY,
    aiGrantRegistry().filter(row => row.id !== id))
}

// Объём выдачи виден списком до создания ключа: вызывающий показывает
// эти заметки владельцу и только потом шифрует пакет.
export function selectAiNotes(notes: Note[], scope: AiScope): Note[] {
  const live = notes.filter(note => !note.deleted)
  if (scope.kind === "folder") {
    const folder = scope.value.trim().replace(/\/+$/, "")
    if (!folder) return []
    return live.filter(note =>
      note.folder === folder || note.folder.startsWith(folder + "/"))
  }
  if (scope.kind === "tag") {
    const tag = scope.value.trim().replace(/^#/, "").toLowerCase()
    if (!tag) return []
    return live.filter(note => {
      const tags = new Set([
        ...note.tags.map(t => t.replace(/^#/, "").toLowerCase()),
        ...extractHashtags(note.body).map(t => t.toLowerCase())
      ])
      return tags.has(tag)
    })
  }
  return live.filter(note =>
    tasksFromNote(note).some(task => !task.done))
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text)))
  return Array.from(hash).map(b => b.toString(16).padStart(2, "0")).join("")
}

// Создаёт выдачу и возвращает секреты один раз: токен доступа и ключ
// пакета. На сервер уходят хэш токена и шифротекст пакета.
export async function issueAiGrant(
  notes: Note[],
  scope: AiScope,
  options: { ttlDays: number; label: string; now?: number }
): Promise<AiGrantRecord & { token: string; packageKey: string }> {
  const now = options.now ?? Date.now()
  const selected = selectAiNotes(notes, scope)
  const id = crypto.randomUUID()
  const token = "mai_" + base64Url(randomBytes(32))
  const keyBytes = randomBytes(32)
  const payload: AiPackagePayload = {
    v: 1,
    scope,
    createdAt: now,
    notes: selected.map(note => ({
      title: noteTitle(note),
      body: note.body,
      folder: note.folder,
      tags: note.tags,
      created: note.created,
      updated: note.updated
    }))
  }
  const cipher = await encryptJson(payload, keyBytes, "muninn-ai-v1:" + id)
  const expiresAt = now + options.ttlDays * 24 * 60 * 60 * 1000
  await apiCreateAiGrant({
    id,
    tokenHash: await sha256Hex(token),
    payload: cipher,
    noteCount: selected.length,
    expiresAt
  })
  const record: AiGrantRecord = {
    id,
    label: options.label.trim() || "AI-доступ",
    scope,
    noteCount: selected.length,
    createdAt: now,
    expiresAt
  }
  rememberAiGrant(record)
  return { ...record, token, packageKey: base64Url(keyBytes) }
}

// Расшифровка пакета на стороне шлюза/получателя (и в тестах).
export async function decryptAiPackage(
  payload: string, packageKey: string, grantId: string
): Promise<AiPackagePayload> {
  const parsed = await decryptJson<AiPackagePayload>(
    payload, bytesFromBase64Url(packageKey), "muninn-ai-v1:" + grantId)
  if (parsed.v !== 1 || !Array.isArray(parsed.notes)) {
    throw new Error("Некорректный AI-пакет.")
  }
  return parsed
}

// --- Клиппер ---

// Букмарклет без токенов: открывает Muninn с параметрами share-target,
// выделение и адрес страницы остаются в URL до входа и превращаются в
// заметку локально. Открытый текст на сервер не отправляется.
export function clipperBookmarklet(origin: string): string {
  const code =
    "(()=>{const s=String(getSelection()||'').slice(0,8000);" +
    "const u=new URL(" + JSON.stringify(origin + "/") + ");" +
    "u.searchParams.set('title',document.title.slice(0,300));" +
    "if(s)u.searchParams.set('text',s);" +
    "u.searchParams.set('url',location.href);" +
    "open(u.toString(),'_blank','noopener')})()"
  return "javascript:" + encodeURIComponent(code)
}
