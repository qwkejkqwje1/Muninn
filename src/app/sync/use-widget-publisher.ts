import { type MutableRefObject, useRef } from "react"
import { putWidgetFeed } from "../../core/cloud-client"
import type { Session } from "../../core/crypto"
import type { Vault } from "../../core/models"
import {
  buildWidgetFeed, widgetFeedHash, unwrapWidgetKey, encryptWidgetFeed
} from "../../core/widget"

// Фид виджета Pogodel: публикуем после успешной синхронизации,
// только если хэш задач изменился (или принудительно при
// подключении/перевыпуске, когда сменился ключ).
export function useWidgetPublisher(sessionRef: MutableRefObject<Session>) {
  const widgetFeedHashRef = useRef("")
  const widgetPublishingRef = useRef(false)
  const widgetPublishPendingRef = useRef<{
    vault: Vault
    generation: number
    force: boolean
  } | null>(null)

  async function publishWidgetFeed(
    vaultSnapshot: Vault,
    generation: number,
    force = false
  ): Promise<void> {
    if (!vaultSnapshot.widgetKey) return
    if (widgetPublishingRef.current) {
      // Правка во время отправки фида не теряется: после текущей
      // публикации уйдёт самая свежая версия.
      widgetPublishPendingRef.current = {
        vault: vaultSnapshot, generation, force
      }
      return
    }
    widgetPublishingRef.current = true
    try {
      let current: { vault: Vault; generation: number; force: boolean } |
        null = { vault: vaultSnapshot, generation, force }
      while (current) {
        const widgetKey = current.vault.widgetKey
        if (widgetKey) {
          const feed = buildWidgetFeed(current.vault.notes, Date.now())
          const hash = await widgetFeedHash(feed)
          if (current.force || hash !== widgetFeedHashRef.current) {
            const raw = await unwrapWidgetKey(
              sessionRef.current.key, widgetKey)
            try {
              const payload = await encryptWidgetFeed(raw, feed)
              await putWidgetFeed({
                v: 1,
                generation: current.generation,
                updatedAt: feed.generatedAt,
                payload
              })
            } finally {
              raw.fill(0)
            }
            widgetFeedHashRef.current = hash
          }
        }
        current = widgetPublishPendingRef.current
        widgetPublishPendingRef.current = null
      }
    } catch {
      // Фид догонит при следующей синхронизации: хэш не
      // запоминаем, индикатор синхронизации не трогаем.
      widgetPublishPendingRef.current = null
    } finally {
      widgetPublishingRef.current = false
    }
  }

  return {
    publishWidgetFeed
  }
}
