import { useRef, useState } from "react"
import { z } from "zod"
import { copyTextDialog } from "../../components/ConfirmDialog"
import {
  issueWidgetToken, revokeWidgetToken, fetchInbox, ackInbox,
  type InboxItem, type StuckInboxItem
} from "../../core/cloud-client"
import { toImage } from "../../core/clip-image"
import { base64 } from "../../core/crypto"
import { logDiag } from "../../core/diag-log"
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
    "sessionRef" | "change" | "commit" | "restored" | "writing" | "conflictRef" | "unsavedRef"> &
  Pick<ReturnType<typeof useToast>,
    "setToast">

export function useInbox({
  sessionRef, change, commit, restored, setToast, writing, conflictRef,
  unsavedRef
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
  // 1.0.15: команды виджета, чья заметка/задача не нашлась
  // (not-found), уже показанные владельцу в этой сессии. Сама
  // команда при этом НЕ подтверждается серверу и остаётся в
  // очереди ящика: заметка может приехать с другого устройства
  // позже, и повторная доставка применит команду тогда. Раньше
  // статус игнорировался, item ack-ился — команда терялась
  // навсегда и молча.
  const reportedNotFoundRef = useRef(new Set<string>())

  // Нерасшифрованные записи очереди: раньше они молча копились
  // на сервере, пока очередь из 200 не заполнялась и новые
  // записи не начинали получать INBOX_FULL, невидимый в
  // приложении. Теперь счётчик и сами записи (шифротекст)
  // видны в настройках: скачать или удалить — выбор владельца.
  const [inboxStuck, setInboxStuckState] =
    useState<StuckInboxItem[]>([])
  const inboxStuckRef = useRef<StuckInboxItem[]>([])
  function setInboxStuck(items: StuckInboxItem[]) {
    inboxStuckRef.current = items
    setInboxStuckState(items)
  }
  const stuckOf = (
    item: InboxItem, reason: StuckInboxItem["reason"]
  ): StuckInboxItem => ({
    id: item.id, mode: item.mode, body: item.body,
    createdAt: item.createdAt, reason
  })

  // Удалить нерасшифрованные записи с сервера тем же ack, что и
  // обработанные: протокол сервера не меняется. Ошибка ack
  // пробрасывается, список на экране остаётся.
  async function deleteStuckInbox(): Promise<number> {
    const ids = inboxStuckRef.current.map(item => item.id)
    if (!ids.length) return 0
    await ackInbox(ids)
    setInboxStuck([])
    return ids.length
  }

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
      if (!items.length) {
        setInboxStuck([])
        return 0
      }
      const stuck: StuckInboxItem[] = []

      const addedNotes: Note[] = []
      // Команды расширения и виджета расшифровываются отдельно от вырезок.
      // Item команды подтверждается только после applied/duplicate:
      // not-found остаётся в очереди ящика (см. reportedNotFoundRef).
      const commandItems: {
        itemId: string
        command: Awaited<ReturnType<typeof decryptWidgetCommand>>
      }[] = []
      const handled: string[] = []
      const widgetKey = sessionRef.current.vault.widgetKey
      // Ключ от прежней смены ключа хранилища не должен стопорить входящие.
      const raw = widgetKey
        ? await unwrapWidgetKey(sessionRef.current.key, widgetKey).catch(() => null)
        : null
      for (const item of items.filter(i => i.body.startsWith(WIDGET_PREFIX))) {
        if (!raw) {
          stuck.push(stuckOf(item, "widget-no-key"))
          continue
        }
        try {
          commandItems.push({
            itemId: item.id,
            command: await decryptWidgetCommand(raw, item.body)
          })
        } catch {
          // чужой ключ: оставляем в ящике, мусорную заметку не создаём
          stuck.push(stuckOf(item, "widget-undecryptable"))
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
            !sessionRef.current.vault.inboxKey) {
          stuck.push(stuckOf(item, "no-key"))
          continue
        }
        let title = item.title
        let body = item.body
        let itemFolder = item.folder
        let tags = item.tags
        let mode = item.mode
        let clip = false
        let image = ""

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
            clip = opened.clip === true
            image = opened.image ?? ""
          } catch {
            // Не расшифровалось: оставляем в ящике, не подтверждаем.
            stuck.push(stuckOf(item, "undecryptable"))
            continue
          }
        }

        const raw = body || title
        // Вырезку не разбираем как быстрый ввод: даты и @ остаются в тексте.
        const capture = clip ? null : buildCapture(
          mode,
          raw,
          new Date(item.createdAt || Date.now()),
          folderPaths
        )
        handled.push(item.id)
        const n = newNote(capture?.body ?? body)
        // Повторная доставка той же записи не создаёт дубль.
        if (z.uuid().safeParse(item.id).success) n.id = item.id
        n.title = (title || capture?.title || "").slice(0, 300)
        n.folder = (itemFolder || capture?.folder || "Входящие").slice(0, 100)
        n.tags = [...new Set(
          (Array.isArray(tags) ? tags : [])
            .filter((t): t is string => typeof t === "string")
            .map(t => t.slice(0, 100)))].slice(0, 100)
        n.body = n.body.slice(0, 1000000)
        if (item.createdAt > 0) {
          n.created = item.createdAt
          n.updated = item.createdAt
        }
        if (image) {
          try { n.images = [await toImage(image)] }
          catch { n.body = (n.body + "\n\n(картинку прочитать не удалось)").trim() }
        }
        addedNotes.push(n)
      }

      setInboxStuck(stuck)
      if (!handled.length && !commandItems.length) return 0
      addedNotes.reverse()

      const today = new Date().toLocaleDateString("sv")
      // Сухой прогон команд поверх того же входа, что получит
      // commit: решает, есть ли вообще что сохранять. Пакет из
      // одних duplicate/not-found не должен плодить публикацию
      // новой generation на каждом опросе ящика.
      const dryStatuses: string[] = []
      let freshCount = 0
      {
        const current = sessionRef.current.vault
        const have = new Set(current.notes.map(n => n.id))
        const fresh = addedNotes.filter(n => !have.has(n.id))
        freshCount = fresh.length
        let dry = { ...current, notes: [...fresh, ...current.notes] }
        for (const { command } of commandItems) {
          const applied = applyWidgetCommand(dry, command, today, folderPaths)
          dry = applied.vault
          dryStatuses.push(applied.status)
        }
      }
      const appliedCount =
        dryStatuses.filter(status => status === "applied").length

      // Видимый след not-found: журнал диагностики и тост, один раз
      // на команду за сессию. Повторные доставки молча ждут заметку
      // в очереди ящика и дублей не плодят (дедуп по commandId в
      // widgetCommands сработает, когда команда применится).
      const reportNotFound = (statuses: string[]) => {
        const fresh = commandItems.filter(({ command }, i) =>
          statuses[i] === "not-found" &&
          !reportedNotFoundRef.current.has(command.commandId))
        if (!fresh.length) return false
        for (const { command } of fresh) {
          reportedNotFoundRef.current.add(command.commandId)
          logDiag("error",
            "Команда виджета ждёт заметку, которой нет на этом " +
            "устройстве (commandId " + command.commandId + "); " +
            "оставлена в очереди входящих")
        }
        return true
      }

      if (!freshCount && !appliedCount) {
        // 1.0.19 (A, второй опрос): заметка в памяти ещё не
        // значит сохранена. Пока есть несохранённое, дубли не
        // подтверждаем: сначала повторяем сохранение текущего
        // состояния и ждём durable.
        if (unsavedRef?.current) {
          const retry = commit(v => ({ ...v }))
          if (!(await retry.durable)) return 0
        }
        // Сохранять нечего: подтверждаем только дубли команд и
        // уже имеющиеся записи, not-found остаётся в ящике.
        const ack = [
          ...handled,
          ...commandItems
            .filter((_, i) => dryStatuses[i] === "duplicate")
            .map(({ itemId }) => itemId)
        ]
        if (ack.length) await ackInbox(ack).catch(() => {})
        if (reportNotFound(dryStatuses)) {
          setToast({
            text: "Команда виджета ждёт заметку с другого устройства"
          })
        }
        return 0
      }

      // Статусы последнего прогона трансфора: при hold трансфор
      // может переиграться поверх нового состояния, и ack должен
      // соответствовать именно итоговому применению.
      let lastStatuses = dryStatuses
      const { durable } = commit(v => {
        const have = new Set(v.notes.map(n => n.id))
        const fresh = addedNotes.filter(n => !have.has(n.id))
        const statuses: string[] = []
        const next = commandItems.reduce((acc, { command }) => {
          const applied = applyWidgetCommand(acc, command, today, folderPaths)
          statuses.push(applied.status)
          return applied.vault
        }, { ...v, notes: [...fresh, ...v.notes] })
        lastStatuses = statuses
        return next
      })
      // Подтверждаем только то, что уже лежит на устройстве или в облаке.
      // Команда подтверждается при applied/duplicate либо если её
      // commandId уже в widgetCommands итогового хранилища;
      // not-found не подтверждается и будет доставлена повторно.
      // 1.0.18 (A): подтверждаем серверу только если запись
      // реально легла на диск или в облако. Раньше synced
      // завершался успешно и при неудачной отправке, и запись
      // удалялась с сервера, оставшись только в памяти вкладки.
      const saved = await durable
      if (!saved) {
        setToast({
          text: "Входящие записи не сохранены на устройстве и " +
            "не отправлены в облако: они остались в очереди входящих"
        })
        return 0
      }
      const remembered = new Set(
        sessionRef.current.vault.widgetCommands ?? [])
      const ack = [
        ...handled,
        ...commandItems
          .filter(({ command }, i) =>
            lastStatuses[i] === "applied" ||
            lastStatuses[i] === "duplicate" ||
            remembered.has(command.commandId))
          .map(({ itemId }) => itemId)
      ]
      if (ack.length) await ackInbox(ack).catch(() => {})
      const notFoundReported = reportNotFound(lastStatuses)
      if (!addedNotes.length) {
        if (notFoundReported) {
          setToast({
            text: "Команда виджета ждёт заметку с другого устройства"
          })
        }
        return appliedCount
      }

      setToast({
        text:
          (addedNotes.length === 1
            ? "Получена запись через API"
            : `Получено записей через API: ${addedNotes.length}`) +
          (notFoundReported
            ? "; команда виджета ждёт заметку с другого устройства"
            : ""),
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
    enableSealedInbox,
    inboxStuck,
    deleteStuckInbox
  }
}
