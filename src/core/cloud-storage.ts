import type { Envelope } from "./crypto"

import {
  loadCloudVault,
  saveCloudVault,
  getCloudHead,
  CloudError,
  disconnectCloud
} from "./cloud-client"

interface RemoteState {
  loaded: boolean

  snapshotId: string | null

  vaultId: string | null

  revision: number | null

  savedAt: number | null
}

const state: RemoteState = {
  loaded: false,

  snapshotId: null,

  vaultId: null,

  revision: null,

  savedAt: null
}

let operationInProgress = false

function assertIdle() {
  if (operationInProgress) {
    throw new Error(
      "Дождитесь завершения облачной операции."
    )
  }
}

export const cloudStorage = {
  async read(): Promise<Envelope | null> {
    assertIdle()

    operationInProgress = true

    try {
      const result = await loadCloudVault()

      state.loaded = true

      state.snapshotId = result.snapshotId

      state.vaultId =
        result.envelope?.vaultId ?? null

      state.revision =
        result.envelope?.revision ?? null

      state.savedAt = result.savedAt ?? null

      return result.envelope
    } finally {
      operationInProgress = false
    }
  },

  async write(
    envelope: Envelope,
    expectedRevision: number | null,
    _options?: { replaceVault?: boolean }
  ): Promise<void> {
    assertIdle()

    if (!state.loaded) {
      throw new Error(
        "Сначала необходимо загрузить облачное хранилище."
      )
    }

    if (state.revision !== expectedRevision) {
      throw new CloudError(
        "Локальная ревизия устарела.",
        "REVISION_CONFLICT",
        409
      )
    }

    if (
      state.vaultId !== null &&
      state.vaultId !== envelope.vaultId
    ) {
      throw new CloudError(
        "Замена другим хранилищем запрещена.",
        "VAULT_MISMATCH",
        409
      )
    }

    if (
      expectedRevision !== null &&
      envelope.revision !== expectedRevision + 1
    ) {
      throw new CloudError(
        "Недопустимая последовательность ревизий.",
        "INVALID_REVISION",
        409
      )
    }

    operationInProgress = true

    try {
      const result = await saveCloudVault(
        envelope,
        state.snapshotId
      )

      state.snapshotId = result.snapshotId

      state.vaultId = envelope.vaultId

      state.revision = result.revision

      state.savedAt = result.savedAt
    } finally {
      operationInProgress = false
    }
  },

  async hasRemoteChanges(): Promise<boolean> {
    if (!state.loaded || operationInProgress) {
      return false
    }

    const head = await getCloudHead()

    return state.snapshotId !== head.snapshotId
  },

  getRevision() {
    return state.revision
  },

  getLastSavedAt() {
    return state.savedAt
  },

  isBusy() {
    return operationInProgress
  },

  close() {
    if (operationInProgress) {
      throw new Error(
        "Сохранение ещё не завершено."
      )
    }

    state.loaded = false

    state.snapshotId = null

    state.vaultId = null

    state.revision = null

    state.savedAt = null

    disconnectCloud()
  }
}
