import { useRef } from "react"
import { z } from "zod"
import { copyTextDialog } from "../../components/ConfirmDialog"
import { issueWidgetToken, revokeWidgetToken, fetchInbox, ackInbox } from "../../core/cloud-client"
import { base64 } from "../../core/crypto"
import { SEALED_PREFIX, unsealInboxPayload, generateInboxKeyPair } from "../../core/inbox-crypto"
import { type Note, newNote } from "../../core/models"
import { allFolderPaths } from "../../core/organization/folder-ops"
import { buildCapture } from "../../core/quick-parse"
import {
  generateWidgetKey, decryptWidgetCommand, unwrapWidgetKey, WIDGET_PREFIX,
  applyWidgetCommand
} from "../../core/widget"
import { useToast } from "../use-toast"
import { useVaultStore } from "./use-vault-store"

// Внешний мир: API входящих, запечатанный ящик и виджет.
type Deps =
  Pick<ReturnType<typeof useVaultStore>,
    "sessionRef" | "change" | "commit" | "restored" | "writing" | "conflictRef"> &
  Pick<ReturnType<typeof useToast>,
    "setToast">

export function useInbox({
  sessionRef, change, commit, restored, setToast, writing, conflictRef
}: Deps) {
  async function connectWidget() {
    const { widgetKey, raw } = await generateWidgetKey(sessionRef.current.key)
    const { token } = await issueWidgetToken()
    await change(v => ({ ...v, widgetKey }))
    const config = JSON.stringify({ url: location.origin, token, key: base64(raw) })
    try {
      await navigator.clipboard.writeText(config)
      setToast({ text: "Строка подключения скопирована" })
    } catch {
      await copyTextDialog("Строка подключения", config)
    }
  }

  async function disableWidget() {
    await revokeWidgetToken()
    await change(v => ({ ...v, widgetKey: undefined }))
  }

  const inboxPullingRef = useRef(false)

  // Забор очереди внешнего API (/api/v1/inbox): записи расшифровывать
  // не нужно — мы шифруем их локально в хранилище v2 и сразу удаляем
  // из серверной очереди.
  async function pullInbox(): Promise<number> {
    if (inboxPullingRef.current || writing.current || conflictRef.current) {
      return 0
    }
    inboxPullingRef.current = true
    try {
      await restored
      const items = await fetchInbox()
      if (!items.length) return 0

      const addedNotes: Note[] = []
      // Команды расширения и виджета расшифровываются отдельно от вырезок.
      const commands: Awaited<ReturnType<typeof decryptWidgetCommand>>[] = []
      const handled: string[] = []
      const widgetKey = sessionRef.current.vault.widgetKey
      // Ключ от прежней смены ключа хранилища не должен стопорить входящие.
      const raw = widgetKey
        ? await unwrapWidgetKey(sessionRef.current.key, widgetKey).catch(() => null)
        : null
      for (const item of items.filter(i => i.body.startsWith(WIDGET_PREFIX))) {
        if (!raw) continue
        try {
          commands.push(await decryptWidgetCommand(raw, item.body))
          handled.push(item.id)
        } catch {
          // чужой ключ: оставляем в ящике, мусорную заметку не создаём
        }
      }
      const folderPaths = allFolderPaths({
        notes: sessionRef.current.vault.notes,
        folders: sessionRef.current.vault.folders
      })

      for (const item of items.filter(i => !i.body.startsWith(WIDGET_PREFIX))) {
        // Ключ мог прийти с другого устройства позже очереди: без него
        // запись остаётся на сервере до следующей синхронизации.
        if (item.body.startsWith(SEALED_PREFIX) &&
            !sessionRef.current.vault.inboxKey) continue
        let title = item.title
        let body = item.body
        let itemFolder = item.folder
        let tags = item.tags
        let mode = item.mode

        if (
          body.startsWith(SEALED_PREFIX) &&
          sessionRef.current.vault.inboxKey
        ) {
          try {
            const opened = await unsealInboxPayload(
              sessionRef.current.key,
              sessionRef.current.vault.inboxKey,
              body
            )
            title = opened.title ?? title
            body = opened.body
            itemFolder = opened.folder ?? itemFolder
            tags = opened.tags ?? tags
            mode = opened.kind ?? mode
          } catch {
            // Не расшифровалось: оставляем в ящике, не подтверждаем.
            continue
          }
        }

        const raw = body || title
        const capture = buildCapture(
          mode,
          raw,
          new Date(item.createdAt || Date.now()),
          folderPaths
        )
        handled.push(item.id)
        const n = newNote(capture?.body ?? body)
        // Повторная доставка той же записи не создаёт дубль.
        if (z.uuid().safeParse(item.id).success) n.id = item.id
        n.title = title || capture?.title || ""
        n.folder = itemFolder || capture?.folder || "Входящие"
        n.tags = [...new Set([...tags])]
        if (item.createdAt > 0) {
          n.created = item.createdAt
          n.updated = item.createdAt
        }
        addedNotes.push(n)
      }

      if (!handled.length) return 0
      addedNotes.reverse()
      const { stored, synced } = commit(v => {
        const have = new Set(v.notes.map(n => n.id))
        const fresh = addedNotes.filter(n => !have.has(n.id))
        return commands.reduce(
          (next, command) => applyWidgetCommand(
            next, command, new Date().toLocaleDateString("sv"), folderPaths).vault,
          { ...v, notes: [...fresh, ...v.notes] })
      })
      // Подтверждаем только то, что уже лежит на устройстве или в облаке.
      synced.catch(() => {})
      await stored.catch(() => synced)
      await ackInbox(handled).catch(() => {})
      if (!addedNotes.length) return commands.length

      setToast({
        text:
          addedNotes.length === 1
            ? "Получена запись через API"
            : `Получено записей через API: ${addedNotes.length}`,
        note: addedNotes[0]
      })
      return addedNotes.length
    } finally {
      inboxPullingRef.current = false
    }
  }

  async function enableSealedInbox(): Promise<string> {
    // Перевыпуск: сначала забираем то, что зашифровано прежним ключом.
    if (sessionRef.current.vault.inboxKey) await pullInbox()
    const pair = await generateInboxKeyPair(sessionRef.current.key)
    await change(v => ({ ...v, inboxKey: pair }))
    return pair.publicPem
  }

  return {
    connectWidget,
    disableWidget,
    pullInbox,
    enableSealedInbox
  }
}
