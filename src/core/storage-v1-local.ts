import { openDB } from "idb"
import {
  envelopeSchema,
  type Envelope
} from "./crypto"

const db = openDB("muninn-storage", 1, {
  upgrade(database) {
    if (!database.objectStoreNames.contains("vaults")) {
      database.createObjectStore("vaults")
    }
  }
})

export interface VaultStorage {
  read(): Promise<Envelope | null>
  write(
    envelope: Envelope,
    expectedRevision: number | null,
    options?: { replaceVault?: boolean }
  ): Promise<void>
}

export const storage: VaultStorage = {
  async read() {
    const database = await db
    const value = await database.get("vaults", "personal")

    if (value === undefined) return null

    return envelopeSchema.parse(value)
  },

  async write(envelope, expectedRevision, options) {
    const database = await db
    const tx = database.transaction(
      "vaults",
      "readwrite"
    )

    const current = await tx.store.get("personal")

    const revision = current?.revision ?? null

    if (
      revision !== expectedRevision ||
      (
        current &&
        current.vaultId !== envelope.vaultId &&
        !options?.replaceVault
      )
    ) {
      tx.abort()

      try {
        await tx.done
      } catch {
        // Transaction intentionally aborted.
      }

      throw new Error(
        "Хранилище изменилось в другой вкладке. " +
        "Скопируйте несохранённый текст и обновите страницу."
      )
    }

    await tx.store.put(
      envelopeSchema.parse(envelope),
      "personal"
    )

    await tx.done
  }
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) {
      return await navigator.storage.persist()
    }
  } catch {
    // Storage persistence is browser-dependent.
  }

  return false
}
