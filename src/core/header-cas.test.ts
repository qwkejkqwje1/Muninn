// 1.0.7: CAS заголовка по хэшу загрузки сессии, а не по свежему
// хэшу перед записью (аудит 1.0.6: CAS был декоративным).
// Настоящий клиент, воркер и SQLite с миграциями, как e2e.test.
// @ts-ignore
import { readdirSync, readFileSync } from "node:fs"
// @ts-ignore
import { createRequire } from "node:module"
// @ts-ignore
import { timingSafeEqual } from "node:crypto"
import { expect, it, vi } from "vitest"
// @ts-ignore
import worker from "../../worker/index.js"
import { connectCloud, putObject } from "./cloud-client"
import { headerMatchesKey, rekeyEnvelope, rotateVaultKey } from "./crypto"
import {
  createV2, loadHeader, loadHeaderWithDigest, openV2, updateHeaderV2,
  resolveHeaderDigest, HEADER_CHANGED_MESSAGE
} from "./vault-v2"

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite")

async function harness() {
  ;(crypto.subtle as any).timingSafeEqual ??= timingSafeEqual
  const sql = new DatabaseSync(":memory:")
  for (const f of readdirSync("migrations").sort())
    sql.exec(readFileSync("migrations/" + f, "utf8"))
  const DB = { prepare(q: string) {
    let args: unknown[] = []
    const s = {
      bind: (...a: unknown[]) => (args = a, s),
      first: async () => sql.prepare(q).get(...args) ?? null,
      all: async () => ({ results: sql.prepare(q).all(...args) }),
      run: async () => ({
        meta: { changes: Number(sql.prepare(q).run(...args).changes) }
      })
    }
    return s
  } }
  const kv = new Map<string, Uint8Array>()
  const env = {
    DB, MUNINN_ACCESS_TOKEN: "t".repeat(48),
    VAULT: {
      put: async (k: string, v: Uint8Array) => void kv.set(k, new Uint8Array(v)),
      get: async (k: string) => kv.get(k)?.slice().buffer ?? null,
      delete: async (k: string) => void kv.delete(k)
    }
  }
  vi.stubGlobal("window", globalThis)
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    worker.fetch(new Request("https://x" + path, init), env, {}))
  await connectCloud(env.MUNINN_ACCESS_TOKEN)
  return { sql }
}

// Другое устройство меняет заголовок напрямую, мимо нашей сессии.
async function otherDeviceChangesHeader() {
  const loaded = await loadHeaderWithDigest()
  const changed = {
    ...loaded!.header,
    salt: (loaded!.header.salt[0] === "A" ? "B" : "A") +
      loaded!.header.salt.slice(1)
  }
  await putObject("header", "header",
    new TextEncoder().encode(JSON.stringify(changed)), false, loaded!.digest)
  return changed
}

it("смена пароля после чужой смены заголовка даёт понятный отказ, а не порчу", async () => {
  await harness()
  const password = "пароль-устройства-а-123"
  await createV2(password)
  const loaded = await loadHeaderWithDigest()
  const session = await openV2(
    loaded!.header, password, false, undefined, undefined, loaded!.digest)
  expect(session.headerDigest).toBe(loaded!.digest)

  const changed = await otherDeviceChangesHeader()

  const { envelope } = await rekeyEnvelope(
    session.envelope, password, password + "-новый")
  await expect(updateHeaderV2(session, envelope))
    .rejects.toThrow(HEADER_CHANGED_MESSAGE)
  // Заголовок другого устройства не перезаписан.
  expect((await loadHeader())!.salt).toBe(changed.salt)
}, 60000)

it("сессия без хэша загрузки сверяется по обёрткам и тоже не портит чужую смену", async () => {
  await harness()
  const password = "пароль-снимка-12345"
  const { session } = await createV2(password)
  // Fast snapshot старого формата: хэша в сессии нет.
  const snapshotSession = { ...session, headerDigest: undefined }
  const changed = await otherDeviceChangesHeader()
  const { envelope } = await rekeyEnvelope(
    snapshotSession.envelope, password, password + "-новый")
  await expect(updateHeaderV2(snapshotSession, envelope))
    .rejects.toThrow(HEADER_CHANGED_MESSAGE)
  expect((await loadHeader())!.salt).toBe(changed.salt)
}, 60000)

it("обычная смена пароля проходит и обновляет хэш сессии", async () => {
  await harness()
  const password = "пароль-обычный-1234"
  const { session } = await createV2(password)
  const next = password + "-новый"
  const { envelope } = await rekeyEnvelope(session.envelope, password, next)
  const updated = await updateHeaderV2(session, envelope)
  expect(updated.headerDigest).not.toBe(session.headerDigest)
  const loaded = await loadHeaderWithDigest()
  expect(loaded!.digest).toBe(updated.headerDigest)
  const reopened = await openV2(
    loaded!.header, next, false, undefined, undefined, loaded!.digest)
  expect(reopened.headerDigest).toBe(loaded!.digest)
}, 60000)

it("1.0.9: заголовок после смены пароля подходит ключу сессии, после ротации — нет", async () => {
  await harness()
  const password = "пароль-сверки-12345"
  const { session } = await createV2(password)
  const { envelope } = await rekeyEnvelope(
    session.envelope, password, password + "-новый")
  const updated = await updateHeaderV2(session, envelope)
  // Смена пароля: ключ тот же, доверенное устройство тихо примет
  // новые обёртки при опросе головы.
  expect(await headerMatchesKey(updated.envelope, session.key)).toBe(true)
  // Полная ротация: ключ другой, сессию надо переоткрывать.
  const rotated = await rotateVaultKey(
    updated.envelope, password + "-новый", password + "-третий",
    session.vault)
  expect(await headerMatchesKey(rotated.session.envelope, session.key))
    .toBe(false)
}, 60000)

it("1.0.9: resolveHeaderDigest останавливает ротацию устаревшей сессии", async () => {
  await harness()
  const password = "пароль-ротации-12345"
  const { session } = await createV2(password)
  await otherDeviceChangesHeader()
  const snapshotSession = { ...session, headerDigest: undefined }
  await expect(resolveHeaderDigest(snapshotSession))
    .rejects.toThrow(HEADER_CHANGED_MESSAGE)
}, 60000)
