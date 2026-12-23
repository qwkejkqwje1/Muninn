import { base64, bytes64 } from "./crypto"
import { newNote, noteTitle, type Note, type Vault } from "./models"
import { buildCapture } from "./quick-parse"
import { isChecklistFolder, tasksFromNote, toggleTask } from "./tasks"

// Виджет задач Pogodel (0.6.43): симметричный ключ виджета,
// зашифрованный фид открытых задач на сервере и команды обратно
// через очередь Inbox. Мастер-пароль и vaultKey в виджет не
// попадают; сервер открытого текста задач не видит.
//
// Форматы (Pogodel строится по той же спецификации):
// - строка подключения (JSON в буфер обмена): {url, token, key}
//   key — base64 от 32 байт ключа виджета, token — mwt_…
// - фид GET/PUT /api/v1/widget/tasks:
//   {v:1, generation, updatedAt, payload}
//   payload = base64(IV12 || AES-256-GCM ciphertext),
//   AAD "muninn-widget-feed-v1", открытый текст:
//   {generatedAt, tasks:[{id, noteId, title, due, priority,
//   noteTitle, folder}]} — только открытые задачи, due
//   "YYYY-MM-DD" или null.
// - команда POST /api/v1/inbox с токеном виджета:
//   {mode:"note", body:"MUNINN-WIDGET-V1:" +
//     base64(IV12 || AES-256-GCM ciphertext)}
//   AAD "muninn-widget-inbox-v1", открытый текст JSON:
//   {kind:"command", commandId, op:"setDone", noteId, taskId,
//    done} либо {kind:"task", commandId, text}.

export const WIDGET_PREFIX = "MUNINN-WIDGET-V1:"
const KEY_AAD = new TextEncoder().encode("muninn-widget-key-v1")
const FEED_AAD = new TextEncoder().encode("muninn-widget-feed-v1")
const INBOX_AAD = new TextEncoder().encode("muninn-widget-inbox-v1")
const enc = new TextEncoder()
const dec = new TextDecoder("utf-8", { fatal: true })

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
// Потолок фида: сервер принимает payload до 512 КБ, поэтому
// публикуем не больше 1200 ближайших задач.
export const WIDGET_FEED_MAX_TASKS = 1200
export const WIDGET_COMMANDS_KEPT = 200

export interface WidgetKey {
  wrapped: { iv: string; cipher: string }
}

export interface WidgetFeedTask {
  id: string
  noteId: string
  title: string
  due: string | null
  priority: number
  noteTitle: string
  folder: string
}

export interface WidgetFeed {
  generatedAt: number
  tasks: WidgetFeedTask[]
}

export type WidgetCommand =
  | {
      kind: "command"
      commandId: string
      op: "setDone"
      noteId: string
      taskId: string
      done: boolean
    }
  | { kind: "task"; commandId: string; text: string }
  | {
      kind: "note"
      commandId: string
      text: string
      image?: { type: "image/webp"; data: string }
    }

async function importWidgetKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw", raw.slice().buffer, "AES-GCM", false, ["encrypt", "decrypt"])
}

async function wrapRawKey(
  vaultKey: CryptoKey, raw: Uint8Array
): Promise<WidgetKey> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: KEY_AAD, tagLength: 128 },
    vaultKey, raw.slice().buffer))
  return { wrapped: { iv: base64(iv), cipher: base64(cipher) } }
}

// Новый ключ виджета: сырые байты нужны один раз — для конфига
// Pogodel; в хранилище кладётся только завёрнутая копия.
export async function generateWidgetKey(
  vaultKey: CryptoKey
): Promise<{ widgetKey: WidgetKey; raw: Uint8Array }> {
  const raw = crypto.getRandomValues(new Uint8Array(32))
  return { widgetKey: await wrapRawKey(vaultKey, raw), raw }
}

export async function unwrapWidgetKey(
  vaultKey: CryptoKey, widgetKey: WidgetKey
): Promise<Uint8Array> {
  const raw = new Uint8Array(await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes64(widgetKey.wrapped.iv),
      additionalData: KEY_AAD,
      tagLength: 128
    },
    vaultKey,
    bytes64(widgetKey.wrapped.cipher)))
  if (raw.byteLength !== 32) {
    throw new Error("Повреждённый ключ виджета.")
  }
  return raw
}

// Переобёртка при полной ротации vaultKey: сам ключ виджета не
// меняется, конфиг Pogodel продолжает работать.
export async function rewrapWidgetKey(
  oldVaultKey: CryptoKey,
  newVaultKey: CryptoKey,
  widgetKey: WidgetKey
): Promise<WidgetKey> {
  const raw = await unwrapWidgetKey(oldVaultKey, widgetKey)
  try {
    return await wrapRawKey(newVaultKey, raw)
  } finally {
    raw.fill(0)
  }
}

async function sealWithWidgetKey(
  raw: Uint8Array, aad: Uint8Array, plain: unknown
): Promise<string> {
  const key = await importWidgetKey(raw)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    key, enc.encode(JSON.stringify(plain))))
  const out = new Uint8Array(12 + cipher.length)
  out.set(iv)
  out.set(cipher, 12)
  return base64(out)
}

async function openWithWidgetKey(
  raw: Uint8Array, aad: Uint8Array, payload: string
): Promise<unknown> {
  const bytes = bytes64(payload)
  if (bytes.byteLength <= 12 + 16) {
    throw new Error("Слишком короткий конверт виджета.")
  }
  const key = await importWidgetKey(raw)
  const plain = new Uint8Array(await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12),
      additionalData: aad,
      tagLength: 128
    },
    key,
    bytes.slice(12)))
  return JSON.parse(dec.decode(plain))
}

export function encryptWidgetFeed(
  raw: Uint8Array, feed: WidgetFeed
): Promise<string> {
  return sealWithWidgetKey(raw, FEED_AAD, feed)
}

export async function decryptWidgetFeed(
  raw: Uint8Array, payload: string
): Promise<WidgetFeed> {
  return await openWithWidgetKey(raw, FEED_AAD, payload) as WidgetFeed
}

export async function encryptWidgetCommand(
  raw: Uint8Array, command: WidgetCommand
): Promise<string> {
  return WIDGET_PREFIX + await sealWithWidgetKey(raw, INBOX_AAD, command)
}

function parseWidgetCommand(value: unknown): WidgetCommand {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Команда виджета не объект.")
  }
  const cmd = value as Record<string, unknown>
  if (
    typeof cmd.commandId !== "string" ||
    !cmd.commandId.trim() ||
    cmd.commandId.length > 128
  ) {
    throw new Error("У команды виджета нет commandId.")
  }
  if (cmd.kind === "command") {
    if (
      cmd.op !== "setDone" ||
      typeof cmd.noteId !== "string" || !cmd.noteId ||
      typeof cmd.taskId !== "string" || !cmd.taskId ||
      typeof cmd.done !== "boolean"
    ) {
      throw new Error("Некорректная команда setDone.")
    }
    return {
      kind: "command",
      commandId: cmd.commandId,
      op: "setDone",
      noteId: cmd.noteId,
      taskId: cmd.taskId,
      done: cmd.done
    }
  }
  if (cmd.kind === "task") {
    if (
      typeof cmd.text !== "string" ||
      !cmd.text.trim() ||
      cmd.text.length > 10000
    ) {
      throw new Error("Некорректная задача виджета.")
    }
    return { kind: "task", commandId: cmd.commandId, text: cmd.text }
  }
  if (cmd.kind === "note") {
    const image = cmd.image as { type?: unknown; data?: unknown } | undefined
    const valid = image === undefined || (image.type === "image/webp" &&
      typeof image.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(image.data))
    if (typeof cmd.text !== "string" || cmd.text.length > 10000 || !valid ||
        (!cmd.text.trim() && !image)) {
      throw new Error("Некорректная заметка виджета.")
    }
    return {
      kind: "note", commandId: cmd.commandId, text: cmd.text,
      ...(image ? { image: { type: "image/webp" as const, data: image.data as string } } : {})
    }
  }
  throw new Error("Неизвестный вид команды виджета.")
}

export async function decryptWidgetCommand(
  raw: Uint8Array, body: string
): Promise<WidgetCommand> {
  if (!body.startsWith(WIDGET_PREFIX)) {
    throw new Error("Не конверт виджета.")
  }
  const opened = await openWithWidgetKey(
    raw, INBOX_AAD, body.slice(WIDGET_PREFIX.length).trim())
  return parseWidgetCommand(opened)
}

// Фид: только открытые задачи активных заметок вне чек-листов
// импорта и шаблонов (всегда, независимо от локального тумблера
// в UI задач) и только со стабильным UUID-маркером: заметки ради
// фида не правим, задача без маркера появится после любого
// редактирования заметки (change() расставляет маркеры).
export function buildWidgetFeed(
  notes: Note[], generatedAt: number
): WidgetFeed {
  const tasks: WidgetFeedTask[] = []
  for (const note of notes) {
    if (note.archived || note.deleted) continue
    if (isChecklistFolder(note.folder)) continue
    for (const task of tasksFromNote(note)) {
      if (task.done || !UUID.test(task.id)) continue
      tasks.push({
        id: task.id,
        noteId: note.id,
        title: task.title,
        due: task.due ?? null,
        priority: task.priority,
        noteTitle: noteTitle(note),
        folder: note.folder
      })
    }
  }
  tasks.sort((a, b) =>
    (a.due ?? "9999-12-31").localeCompare(b.due ?? "9999-12-31") ||
    b.priority - a.priority ||
    a.title.localeCompare(b.title, "ru"))
  return { generatedAt, tasks: tasks.slice(0, WIDGET_FEED_MAX_TASKS) }
}

// Хэш содержимого фида без generatedAt: публикация только когда
// задачи реально изменились, а не при каждом сохранении.
export async function widgetFeedHash(feed: WidgetFeed): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256", enc.encode(JSON.stringify(feed.tasks))))
  return Array.from(digest)
    .map(b => b.toString(16).padStart(2, "0")).join("")
}

export type WidgetApplyStatus = "applied" | "duplicate" | "not-found"

// Применение команды к хранилищу. setDone идемпотентна: целевое
// состояние, а не toggle; завершение повторяющейся задачи плодит
// следующий экземпляр как обычный toggleTask. Дедуп по
// commandId — последние WIDGET_COMMANDS_KEPT в манифесте.
export function applyWidgetCommand(
  vault: Vault,
  command: WidgetCommand,
  today: string,
  folderPaths: string[] = []
): { vault: Vault; status: WidgetApplyStatus } {
  const seen = vault.widgetCommands ?? []
  if (seen.includes(command.commandId)) {
    return { vault, status: "duplicate" }
  }
  const remembered = [...seen, command.commandId]
    .slice(-WIDGET_COMMANDS_KEPT)

  if (command.kind === "task") {
    const capture = buildCapture(
      "task", command.text, new Date(), folderPaths)
    if (!capture) return { vault, status: "not-found" }
    const note = newNote(capture.body)
    note.title = capture.title
    note.folder = capture.folder || "Входящие"
    return {
      vault: {
        ...vault,
        notes: [note, ...vault.notes],
        widgetCommands: remembered
      },
      status: "applied"
    }
  }

  if (command.kind === "note") {
    const note = newNote(command.text)
    note.folder = "Входящие"
    if (command.image) {
      note.images = [{ id: crypto.randomUUID(), name: "image.webp", ...command.image }]
    }
    return {
      vault: { ...vault, notes: [note, ...vault.notes], widgetCommands: remembered },
      status: "applied"
    }
  }

  const note = vault.notes.find(n => n.id === command.noteId)
  const task = note
    ? tasksFromNote(note).find(t => t.id === command.taskId)
    : undefined
  if (!note || !task) return { vault, status: "not-found" }

  if (task.done === command.done) {
    return {
      vault: { ...vault, widgetCommands: remembered },
      status: "applied"
    }
  }
  const body = toggleTask(note, command.taskId, today)
  return {
    vault: {
      ...vault,
      notes: vault.notes.map(n =>
        n.id === note.id ? { ...n, body, updated: Date.now() } : n),
      widgetCommands: remembered
    },
    status: "applied"
  }
}
